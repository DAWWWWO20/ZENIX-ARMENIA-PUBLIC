"use strict";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID = /^USER_[0-9]{3,}$/;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 500 * 1024 * 1024;
const DEFAULT_LEASE_MS = 4 * 60 * 60 * 1000;

const NEXT_PHASES = Object.freeze({
    PREPARED: ["S3_UPLOADING", "ROLLBACK_REQUIRED"],
    S3_UPLOADING: ["S3_UPLOADED", "ROLLBACK_REQUIRED"],
    S3_UPLOADED: ["CHAT_SAVING", "ROLLBACK_REQUIRED"],
    CHAT_SAVING: ["CHAT_SAVED", "RECOVERY_REQUIRED"],
    CHAT_SAVED: ["QUOTA_COMMITTED", "RECOVERY_REQUIRED"],
    QUOTA_COMMITTED: ["COMMITTED", "RECOVERY_REQUIRED"],
    ROLLBACK_REQUIRED: ["ROLLED_BACK"],
    RECOVERY_REQUIRED: [],
    COMMITTED: [],
    ROLLED_BACK: []
});

const TERMINAL = new Set([
    "COMMITTED",
    "ROLLED_BACK"
]);

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateIdentity(userId, transactionId) {
    if (
        typeof userId !== "string" ||
        !USER_ID.test(userId) ||
        typeof transactionId !== "string" ||
        !UUID.test(transactionId)
    ) {
        throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_IDENTITY");
    }

    return {
        userId,
        transactionId: transactionId.toLowerCase(),
        relativePath:
            "attachment-transactions/" +
            transactionId.toLowerCase() +
            ".json"
    };
}

function normalizeContent(content) {
    if (typeof content === "string") {
        try {
            return JSON.parse(content);
        } catch {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_CONTENT");
        }
    }

    return content;
}

function validateAttachments(attachments) {
    if (
        !Array.isArray(attachments) ||
        attachments.length < 1 ||
        attachments.length > MAX_FILES
    ) {
        throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_FILES");
    }

    const seen = new Set();

    return attachments.map(item => {
        if (
            !item ||
            typeof item !== "object" ||
            !UUID.test(item.id || "") ||
            seen.has(item.id.toLowerCase()) ||
            typeof item.name !== "string" ||
            !item.name.trim() ||
            item.name.length > 255 ||
            typeof item.extension !== "string" ||
            !/^[a-z0-9]{1,10}$/.test(item.extension) ||
            typeof item.mimeType !== "string" ||
            !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(item.mimeType) ||
            !Number.isSafeInteger(item.size) ||
            item.size < 1 ||
            item.size > MAX_FILE_BYTES
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_FILE");
        }

        seen.add(item.id.toLowerCase());

        return {
            id: item.id.toLowerCase(),
            name: item.name,
            extension: item.extension,
            mimeType: item.mimeType,
            size: item.size
        };
    });
}

function createNeonChatAttachmentTransactionStore(options = {}) {
    const dbPool = options.dbPool;
    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;

    if (!dbPool || typeof dbPool.query !== "function") {
        throw fail("DATABASE_NOT_AVAILABLE");
    }

    if (
        !Number.isSafeInteger(leaseMs) ||
        leaseMs < 60 * 1000 ||
        leaseMs > 24 * 60 * 60 * 1000
    ) {
        throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_LEASE");
    }

    async function get(userId, transactionId, queryable = dbPool) {
        const identity = validateIdentity(userId, transactionId);

        if (!queryable || typeof queryable.query !== "function") {
            throw fail("INVALID_NEON_ATTACHMENT_QUERYABLE");
        }

        const result = await queryable.query(
            `SELECT content
             FROM public.zenix_user_files
             WHERE user_id = $1
               AND relative_path = $2
             LIMIT 1`,
            [identity.userId, identity.relativePath]
        );

        if (result.rowCount !== 1) return null;

        return normalizeContent(result.rows[0].content);
    }

    async function create(input) {
        if (!input || typeof input !== "object") {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION");
        }

        const identity = validateIdentity(
            input.userId,
            input.transactionId
        );

        if (
            !UUID.test(input.chatId || "") ||
            !UUID.test(input.quotaReservationId || "") ||
            (
                input.requestId !== null &&
                input.requestId !== undefined &&
                !UUID.test(input.requestId)
            )
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_METADATA");
        }

        const attachments = validateAttachments(input.attachments);
        const now = new Date();
        const nowIso = now.toISOString();

        const record = {
            version: 1,
            userId: identity.userId,
            transactionId: identity.transactionId,
            chatId: input.chatId.toLowerCase(),
            requestId: input.requestId
                ? input.requestId.toLowerCase()
                : null,
            quotaReservationId: input.quotaReservationId.toLowerCase(),
            attachments,
            phase: "PREPARED",
            status: "PROCESSING",
            createdAt: nowIso,
            updatedAt: nowIso,
            leaseUntil: new Date(now.getTime() + leaseMs).toISOString(),
            errorCode: null
        };

        const result = await dbPool.query(
            `INSERT INTO public.zenix_user_files
                (user_id, relative_path, content, updated_at)
             VALUES ($1, $2, $3::jsonb, NOW())
             ON CONFLICT (user_id, relative_path) DO NOTHING
             RETURNING relative_path`,
            [
                identity.userId,
                identity.relativePath,
                JSON.stringify(record)
            ]
        );

        if (result.rowCount !== 1) {
            throw fail("NEON_ATTACHMENT_TRANSACTION_ALREADY_EXISTS");
        }

        return record;
    }

    async function transition(input, queryable = dbPool) {
        if (!input || typeof input !== "object") {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_TRANSITION");
        }

        if (!queryable || typeof queryable.query !== "function") {
            throw fail("INVALID_NEON_ATTACHMENT_QUERYABLE");
        }

        const identity = validateIdentity(
            input.userId,
            input.transactionId
        );

        const expectedPhase = input.expectedPhase;
        const nextPhase = input.nextPhase;
        const patch = input.patch || {};

        if (
            !NEXT_PHASES[expectedPhase] ||
            !NEXT_PHASES[expectedPhase].includes(nextPhase) ||
            !patch ||
            typeof patch !== "object" ||
            Array.isArray(patch)
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_TRANSITION");
        }

        const allowedPatchKeys = new Set([
            "errorCode",
            "s3UploadedAt",
            "chatSavedAt",
            "quotaCommittedAt"
        ]);

        if (Object.keys(patch).some(key => !allowedPatchKeys.has(key))) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_PATCH");
        }

        if (
            patch.errorCode !== undefined &&
            (
                typeof patch.errorCode !== "string" ||
                !/^[A-Z0-9_]{1,100}$/.test(patch.errorCode)
            )
        ) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_ERROR_CODE");
        }

        for (const key of [
            "s3UploadedAt",
            "chatSavedAt",
            "quotaCommittedAt"
        ]) {
            if (
                patch[key] !== undefined &&
                (
                    typeof patch[key] !== "string" ||
                    !Number.isFinite(Date.parse(patch[key]))
                )
            ) {
                throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_TIMESTAMP");
            }
        }

        const status =
            nextPhase === "ROLLBACK_REQUIRED"
                ? "ROLLBACK_REQUIRED"
                : nextPhase === "ROLLED_BACK"
                    ? "ROLLED_BACK"
                    : nextPhase === "COMMITTED"
                        ? "COMMITTED"
                        : nextPhase === "RECOVERY_REQUIRED"
                            ? "RECOVERY_REQUIRED"
                            : "PROCESSING";

        const now = new Date();
        const nowIso = now.toISOString();
        const leaseUntil = new Date(now.getTime() + leaseMs).toISOString();
        const expectedStatus =
            expectedPhase === "ROLLBACK_REQUIRED"
                ? "ROLLBACK_REQUIRED"
                : "PROCESSING";

        const result = await queryable.query(
            `UPDATE public.zenix_user_files
             SET content =
                    content ||
                    $3::jsonb ||
                    jsonb_build_object(
                        'phase', $4::text,
                        'status', $5::text,
                        'updatedAt', $6::text,
                        'leaseUntil', $7::text
                    ),
                 updated_at = NOW()
             WHERE user_id = $1
               AND relative_path = $2
               AND content->>'phase' = $8
               AND content->>'status' = $9
             RETURNING content`,
            [
                identity.userId,
                identity.relativePath,
                JSON.stringify(patch),
                nextPhase,
                status,
                nowIso,
                leaseUntil,
                expectedPhase,
                expectedStatus
            ]
        );

        if (result.rowCount !== 1) {
            const current = await get(
                identity.userId,
                identity.transactionId,
                queryable
            );

            if (current && current.phase === nextPhase) {
                return current;
            }

            throw fail("NEON_ATTACHMENT_TRANSACTION_PHASE_CONFLICT");
        }

        return normalizeContent(result.rows[0].content);
    }

    async function markRollbackRequired(userId, transactionId, errorCode) {
        const identity = validateIdentity(userId, transactionId);

        const safeErrorCode =
            typeof errorCode === "string" &&
            /^[A-Z0-9_]{1,100}$/.test(errorCode)
                ? errorCode
                : "ATTACHMENT_TRANSACTION_FAILED";

        const nowIso = new Date().toISOString();

        const result = await dbPool.query(
            `UPDATE public.zenix_user_files
             SET content = content || jsonb_build_object(
                    'phase', 'ROLLBACK_REQUIRED',
                    'status', 'ROLLBACK_REQUIRED',
                    'errorCode', $3::text,
                    'updatedAt', $4::text,
                    'leaseUntil', $4::text
                 ),
                 updated_at = NOW()
             WHERE user_id = $1
               AND relative_path = $2
               AND content->>'status' = 'PROCESSING'
               AND content->>'phase' IN (
                    'PREPARED',
                    'S3_UPLOADING',
                    'S3_UPLOADED'
               )
               AND updated_at <= NOW() - make_interval(
                    secs => $5::double precision / 1000
               )
             RETURNING content`,
            [
                identity.userId,
                identity.relativePath,
                safeErrorCode,
                nowIso,
                leaseMs
            ]
        );

        if (result.rowCount === 1) {
            return normalizeContent(result.rows[0].content);
        }

        return get(identity.userId, identity.transactionId);
    }

    async function renewLease(userId, transactionId, expectedPhase) {
        const identity = validateIdentity(userId, transactionId);

        if (!NEXT_PHASES[expectedPhase]) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_PHASE");
        }

        const now = new Date();
        const result = await dbPool.query(
            `UPDATE public.zenix_user_files
             SET content = content || jsonb_build_object(
                    'updatedAt', $3::text,
                    'leaseUntil', $4::text
                 ),
                 updated_at = NOW()
             WHERE user_id = $1
               AND relative_path = $2
               AND content->>'phase' = $5
               AND content->>'status' = 'PROCESSING'
             RETURNING content`,
            [
                identity.userId,
                identity.relativePath,
                now.toISOString(),
                new Date(now.getTime() + leaseMs).toISOString(),
                expectedPhase
            ]
        );

        if (result.rowCount !== 1) {
            throw fail("NEON_ATTACHMENT_TRANSACTION_LEASE_RENEW_FAILED");
        }

        return normalizeContent(result.rows[0].content);
    }

    async function listExpired(limit = 20) {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
            throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_BATCH");
        }

        const result = await dbPool.query(
            `SELECT user_id, relative_path, content, updated_at
             FROM public.zenix_user_files
             WHERE relative_path LIKE 'attachment-transactions/%.json'
               AND (
                    (
                        content->>'status' = 'ROLLBACK_REQUIRED'
                        AND content->>'phase' = 'ROLLBACK_REQUIRED'
                    )
                    OR (
                        content->>'status' = 'PROCESSING'
                        AND content->>'phase' IN (
                            'PREPARED',
                            'S3_UPLOADING',
                            'S3_UPLOADED'
                        )
                        AND updated_at <=
                            NOW() - ($1::bigint * INTERVAL '1 millisecond')
                    )
               )
             ORDER BY updated_at ASC
             LIMIT $2`,
            [leaseMs, limit]
        );

        return (result.rows || []).map(row => {
            const match = typeof row.relative_path === "string"
                ? /^attachment-transactions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i.exec(row.relative_path)
                : null;

            if (
                typeof row.user_id !== "string" ||
                !USER_ID.test(row.user_id) ||
                !match
            ) {
                throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_QUEUE_ROW");
            }

            const record = normalizeContent(row.content);

            if (
                !record ||
                record.version !== 1 ||
                record.userId !== row.user_id ||
                record.transactionId !== match[1].toLowerCase()
            ) {
                throw fail("INVALID_NEON_ATTACHMENT_TRANSACTION_RECORD");
            }

            return {
                userId: row.user_id,
                transactionId: match[1].toLowerCase(),
                record
            };
        });
    }

    return Object.freeze({
        create,
        get,
        transition,
        markRollbackRequired,
        renewLease,
        listExpired
    });
}

module.exports = {
    createNeonChatAttachmentTransactionStore
};