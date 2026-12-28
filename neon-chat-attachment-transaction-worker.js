"use strict";

const USER_ID = /^USER_[0-9]{3,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CLEANABLE_PHASES = new Set([
    "PREPARED",
    "S3_UPLOADING",
    "S3_UPLOADED"
]);

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function createNeonChatAttachmentTransactionWorker(options = {}) {
    const { dbPool, transactionStore, objectStorage, rollbackQuota } = options;
    const batchSize = options.batchSize ?? 20;
    const now = options.now || (() => Date.now());
    const logger = options.logger || console;

    if (
        !dbPool ||
        typeof dbPool.connect !== "function" ||
        !transactionStore ||
        typeof transactionStore.get !== "function" ||
        typeof transactionStore.listExpired !== "function" ||
        typeof transactionStore.markRollbackRequired !== "function" ||
        typeof transactionStore.transition !== "function" ||
        !objectStorage ||
        typeof objectStorage.deleteFile !== "function" || typeof rollbackQuota !== "function"
    ) {
        throw fail("INVALID_NEON_ATTACHMENT_WORKER_OPTIONS");
    }

    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) {
        throw fail("INVALID_NEON_ATTACHMENT_WORKER_BATCH");
    }

    async function withTransactionLock(userId, transactionId, callback) {
        if (
            typeof userId !== "string" ||
            !USER_ID.test(userId) ||
            typeof transactionId !== "string" ||
            !UUID.test(transactionId) ||
            typeof callback !== "function"
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_LOCK_REQUEST");
        }

        const lockKey =
            "ZENIX:CHAT_ATTACHMENT_TRANSACTION:" +
            userId + ":" + transactionId.toLowerCase();

        const client = await dbPool.connect();
        let lockAcquired = false;
        let releaseError = null;

        try {
            const result = await client.query(
                `SELECT pg_try_advisory_lock(
                    hashtextextended($1, 0)
                ) AS locked`,
                [lockKey]
            );

            lockAcquired = result.rows?.[0]?.locked === true;

            if (!lockAcquired) {
                return { acquired: false, result: null };
            }

            const value = await callback();

            return { acquired: true, result: value };

        } finally {
            try {
                if (lockAcquired) {
                    const result = await client.query(
                        `SELECT pg_advisory_unlock(
                            hashtextextended($1, 0)
                        ) AS unlocked`,
                        [lockKey]
                    );

                    if (result.rows?.[0]?.unlocked !== true) {
                        throw fail("NEON_ATTACHMENT_LOCK_RELEASE_FAILED");
                    }
                }
            } catch (error) {
                releaseError = error;
                throw error;
            } finally {
                client.release(releaseError || undefined);
            }
        }
    }

    function validateRecord(record, userId, transactionId) {
        if (
            !record ||
            typeof record !== "object" ||
            record.version !== 1 ||
            record.userId !== userId ||
            record.transactionId !== transactionId.toLowerCase() || !UUID.test(record.quotaReservationId || "") ||
            typeof record.chatId !== "string" ||
            !UUID.test(record.chatId) ||
            !Array.isArray(record.attachments) ||
            record.attachments.length < 1 ||
            record.attachments.length > 20
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_RECOVERY_RECORD");
        }

        const seen = new Set();

        for (const attachment of record.attachments) {
            if (
                !attachment ||
                typeof attachment !== "object" ||
                typeof attachment.id !== "string" ||
                !UUID.test(attachment.id) ||
                seen.has(attachment.id.toLowerCase()) ||
                typeof attachment.extension !== "string" ||
                !/^[a-z0-9]{1,10}$/.test(attachment.extension) ||
                typeof attachment.mimeType !== "string" ||
                !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(attachment.mimeType)
            ) {
                throw fail("INVALID_NEON_ATTACHMENT_RECOVERY_ITEM");
            }

            seen.add(attachment.id.toLowerCase());
        }
    }

    async function processCandidate(candidate) {
        if (
            !candidate ||
            typeof candidate.userId !== "string" ||
            !USER_ID.test(candidate.userId) ||
            typeof candidate.transactionId !== "string" ||
            !UUID.test(candidate.transactionId)
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_RECOVERY_CANDIDATE");
        }

        return withTransactionLock(
            candidate.userId,
            candidate.transactionId,
            async () => {
                let record = await transactionStore.get(
                    candidate.userId,
                    candidate.transactionId
                );

                if (!record) return false;

                validateRecord(
                    record,
                    candidate.userId,
                    candidate.transactionId
                );

                if (
                    record.status === "COMMITTED" ||
                    record.status === "ROLLED_BACK"
                ) {
                    return false;
                }

                if (
                    record.status === "PROCESSING" &&
                    CLEANABLE_PHASES.has(record.phase)
                ) {
                    const leaseUntil = Date.parse(record.leaseUntil);

                    if (
                        !Number.isFinite(leaseUntil) ||
                        leaseUntil > now()
                    ) {
                        return false;
                    }

                    record = await transactionStore.markRollbackRequired(
                        candidate.userId,
                        candidate.transactionId,
                        "UPLOAD_LEASE_EXPIRED"
                    );
                }

                if (
                    !record ||
                    record.status !== "ROLLBACK_REQUIRED" ||
                    record.phase !== "ROLLBACK_REQUIRED"
                ) {
                    return false;
                }

                validateRecord(
                    record,
                    candidate.userId,
                    candidate.transactionId
                );

                for (const attachment of record.attachments) {
                    await objectStorage.deleteFile({
                        userId: candidate.userId,
                        chatId: record.chatId,
                        attachmentId: attachment.id,
                        extension: attachment.extension,
                        mimeType: attachment.mimeType
                    });
                }

                await rollbackQuota({
                    userId: candidate.userId,
                    reservationId: record.quotaReservationId
                });

                const completed = await transactionStore.transition({
                    userId: candidate.userId,
                    transactionId: candidate.transactionId,
                    expectedPhase: "ROLLBACK_REQUIRED",
                    nextPhase: "ROLLED_BACK"
                });

                if (
                    completed?.status !== "ROLLED_BACK" ||
                    completed?.phase !== "ROLLED_BACK"
                ) {
                    throw fail("NEON_ATTACHMENT_ROLLBACK_NOT_CONFIRMED");
                }

                return true;
            }
        );
    }

    async function run() {
        const candidates = await transactionStore.listExpired(batchSize);

        if (!Array.isArray(candidates)) {
            throw fail("INVALID_NEON_ATTACHMENT_RECOVERY_BATCH");
        }

        const summary = {
            scanned: candidates.length,
            rolledBack: 0,
            skipped: 0,
            failed: 0
        };

        for (const candidate of candidates) {
            try {
                const result = await processCandidate(candidate);

                if (result.acquired && result.result === true) {
                    summary.rolledBack++;
                } else {
                    summary.skipped++;
                }

            } catch (error) {
                summary.failed++;

                logger.error(
                    "ZENIX NEON ATTACHMENT RECOVERY ERROR:",
                    error?.code || error?.message || "UNKNOWN_ERROR"
                );
            }
        }

        return summary;
    }

    return Object.freeze({
        run,
        processCandidate,
        withTransactionLock
    });
}

module.exports = {
    createNeonChatAttachmentTransactionWorker
};