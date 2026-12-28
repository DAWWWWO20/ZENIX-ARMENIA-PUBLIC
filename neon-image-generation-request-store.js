"use strict";

const crypto = require("node:crypto");

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const USER_ID_PATTERN = /^USER_\d{3,}$/;
const JOURNAL_VERSION = 1;

const PHASES = Object.freeze([
    "CLAIMED",
    "QUOTA_RESERVED",
    "PROVIDER_STARTED",
    "IMAGE_STAGED",
    "CHAT_SAVED",
    "QUOTA_COMMITTED",
    "COMPLETED"
]);

const NEXT_PHASE = Object.freeze({
    CLAIMED: "QUOTA_RESERVED",
    QUOTA_RESERVED: "PROVIDER_STARTED",
    PROVIDER_STARTED: "IMAGE_STAGED",
    IMAGE_STAGED: "CHAT_SAVED",
    CHAT_SAVED: "QUOTA_COMMITTED",
    QUOTA_COMMITTED: "COMPLETED"
});

const PATCH_KEYS = new Set([
    "reservationIds",
    "attachment",
    "assistantMessageId"
]);

const RETRYABLE_SAFE_QUEUE_FAILURES = new Set([
    "IMAGE_WORKERS_AI_DAILY_ALLOCATION_EXHAUSTED",
    "CLOUDFLARE_IMAGE_DAILY_LIMIT_REACHED",
    // Lease loss is retryable only when the route confirms the provider never started.
    "IMAGE_GLOBAL_QUEUE_WORKER_LEASE_RENEWAL_FAILED"
]);

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isValidRecoveryLease(value) {
    if (value === undefined || value === null) return true;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value).sort();
    return keys.length === 2 &&
        keys[0] === "expiresAt" &&
        keys[1] === "tokenHash" &&
        Number.isSafeInteger(value.expiresAt) &&
        value.expiresAt > 0 &&
        typeof value.tokenHash === "string" &&
        /^[0-9a-f]{64}$/.test(value.tokenHash);
}

function normalizeRecoveryLeaseDuration(value) {
    const duration = value === undefined ? 30000 : value;
    if (!Number.isSafeInteger(duration) || duration < 5000 || duration > 120000) {
        throw fail("INVALID_IMAGE_REQUEST_RECOVERY_LEASE_DURATION");
    }
    return duration;
}

function validateRecoveryLeaseToken(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
        throw fail("INVALID_IMAGE_REQUEST_RECOVERY_LEASE_TOKEN");
    }
    return value;
}

function hashRecoveryLeaseToken(value) {
    return crypto.createHash("sha256").update(validateRecoveryLeaseToken(value), "utf8").digest("hex");
}

function recoveryLeaseTokenMatches(lease, token) {
    if (!isValidRecoveryLease(lease) || !lease || typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
        return false;
    }
    const expected = Buffer.from(lease.tokenHash, "hex");
    const actual = Buffer.from(hashRecoveryLeaseToken(token), "hex");
    return crypto.timingSafeEqual(expected, actual);
}
function validateIdentity(options) {
    if (
        !options ||
        typeof options !== "object" ||
        typeof options.usersDirectory !== "string" ||
        !options.usersDirectory.trim() ||
        typeof options.userId !== "string" ||
        !USER_ID_PATTERN.test(options.userId) ||
        typeof options.chatId !== "string" ||
        !UUID_PATTERN.test(options.chatId) ||
        typeof options.requestId !== "string" ||
        !UUID_PATTERN.test(options.requestId)
    ) {
        throw fail("INVALID_IMAGE_REQUEST_IDENTITY");
    }

    return {
        userId: options.userId,
        chatId: options.chatId.toLowerCase(),
        requestId: options.requestId.toLowerCase()
    };
}

function getJournalRelativePath(requestId) {
    if (
        typeof requestId !== "string" ||
        !UUID_PATTERN.test(requestId)
    ) {
        throw fail("INVALID_IMAGE_REQUEST_IDENTITY");
    }

    return (
        "image-generation-requests/" +
        requestId.toLowerCase() +
        ".json"
    );
}

function hashPrompt(prompt) {
    if (
        typeof prompt !== "string" ||
        !prompt.trim() ||
        prompt.length > 4000
    ) {
        throw fail("INVALID_IMAGE_PROMPT");
    }

    return crypto
        .createHash("sha256")
        .update(prompt.normalize("NFC").trim(), "utf8")
        .digest("hex");
}

function isValidProviderRequest(value) {
    if (value === undefined || value === null) return true;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;

    const keys = Object.keys(value).sort();
    if (keys.length !== 3 ||
        keys[0] !== "acceptedAt" ||
        keys[1] !== "providerId" ||
        keys[2] !== "requestId") {
        return false;
    }

    return value.providerId === "ai_horde" &&
        typeof value.requestId === "string" &&
        /^[A-Za-z0-9_-]{8,128}$/.test(value.requestId) &&
        Number.isSafeInteger(value.acceptedAt) &&
        value.acceptedAt > 0;
}

function validateRecord(record, identity) {
    if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        record.version !== JOURNAL_VERSION ||
        record.requestId !== identity.requestId ||
        (record.queueAttempt !== undefined && (!Number.isSafeInteger(record.queueAttempt) || record.queueAttempt < 0 || record.queueAttempt > 1000000)) ||
        (record.quotaAttempt !== undefined && (!Number.isSafeInteger(record.quotaAttempt) || record.quotaAttempt < 0 || record.quotaAttempt > 1000000)) ||
        record.userId !== identity.userId ||
        typeof record.promptHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(record.promptHash) ||
        !PHASES.includes(record.phase) ||
        !["PROCESSING", "COMPLETED", "FAILED", "RECOVERY_REQUIRED"].includes(record.status) ||
        typeof record.createdAt !== "string" ||
        !Number.isFinite(Date.parse(record.createdAt)) ||
        typeof record.updatedAt !== "string" ||
        !Number.isFinite(Date.parse(record.updatedAt)) ||
        !isValidProviderRequest(record.providerRequest) ||
        !isValidRecoveryLease(record.recoveryLease) ||
        !Array.isArray(record.reservationIds) ||
        record.reservationIds.some(id =>
            typeof id !== "string" || !UUID_PATTERN.test(id)
        ) ||
        new Set(record.reservationIds).size !== record.reservationIds.length ||
        (record.assistantMessageId !== null &&
            (typeof record.assistantMessageId !== "string" ||
                !UUID_PATTERN.test(record.assistantMessageId))) ||
        (record.errorCode !== null &&
            (typeof record.errorCode !== "string" ||
                record.errorCode.length > 100)) ||
        (record.phase === "COMPLETED") !==
            (record.status === "COMPLETED") ||
        (["FAILED", "RECOVERY_REQUIRED"].includes(record.status) &&
            (typeof record.errorCode !== "string" || !record.errorCode))
    ) {
        throw fail("IMAGE_REQUEST_JOURNAL_INVALID");
    }

    if (record.attachment !== null) {
        const item = record.attachment;

        if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            !UUID_PATTERN.test(item.id) ||
            typeof item.name !== "string" ||
            !item.name.trim() ||
            item.name.length > 180 ||
            !["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) ||
            !Number.isSafeInteger(item.size) ||
            item.size <= 0 ||
            item.kind !== "image"
        ) {
            throw fail("IMAGE_REQUEST_JOURNAL_INVALID");
        }
    }

    if (record.chatId !== identity.chatId) {
        throw fail("IMAGE_REQUEST_IDEMPOTENCY_CONFLICT");
    }

    return record;
}

function publicClaimStatus(record) {
    if (record.status === "COMPLETED") return "COMPLETED";
    if (record.status === "FAILED") return "FAILED";
    if (record.status === "RECOVERY_REQUIRED") return "RECOVERY_REQUIRED";
    return "IN_PROGRESS";
}

function createNeonImageGenerationRequestStore(dependencies) {
    if (
        !dependencies ||
        typeof dependencies !== "object" ||
        typeof dependencies.withUserTransaction !== "function" ||
        typeof dependencies.loadRecord !== "function" ||
        typeof dependencies.saveRecord !== "function"
    ) {
        throw fail("NEON_IMAGE_REQUEST_STORE_DEPENDENCIES_REQUIRED");
    }

    /*
     * IMPORTANT:
     * withUserTransaction must serialize operations for this user
     * and execute the callback inside a Neon database transaction.
     *
     * loadRecord and saveRecord must use that same transaction.
     */
    async function withRequestLock(options, callback) {
        const identity = validateIdentity(options);
        const relativePath = getJournalRelativePath(identity.requestId);

        return dependencies.withUserTransaction(
            identity.userId,
            async () => callback(identity, relativePath)
        );
    }

    async function readRecord(identity, relativePath) {
        let record = await dependencies.loadRecord({
            userId: identity.userId,
            relativePath
        });

        if (record === null || record === undefined) {
            return null;
        }

        if (typeof record === "string") {
            try {
                record = JSON.parse(record);
            } catch {
                throw fail("IMAGE_REQUEST_JOURNAL_CORRUPT");
            }
        }

        try {
            validateRecord(record, identity);
        } catch (error) {
            if (error.code === "IMAGE_REQUEST_IDEMPOTENCY_CONFLICT") {
                throw error;
            }

            throw fail("IMAGE_REQUEST_JOURNAL_CORRUPT");
        }

        return record;
    }

    async function writeRecord(identity, relativePath, record) {
        validateRecord(record, identity);

        await dependencies.saveRecord({
            userId: identity.userId,
            relativePath,
            record: clone(record)
        });
    }

    async function claimImageGenerationRequest(options) {
        const identity = validateIdentity(options || {});
        const promptHash = hashPrompt(options.prompt);
        const queueAttempt = options.queueAttempt === undefined
            ? 0
            : options.queueAttempt;

        if (
            !Number.isSafeInteger(queueAttempt) ||
            queueAttempt < 0 ||
            queueAttempt > 1000000
        ) {
            throw fail("INVALID_IMAGE_REQUEST_QUEUE_ATTEMPT");
        }

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const existing = await readRecord(
                lockedIdentity,
                relativePath
            );

            if (existing) {
                if (existing.promptHash !== promptHash) {
                    throw fail("IMAGE_REQUEST_IDEMPOTENCY_CONFLICT");
                }

                const previousQueueAttempt = Number.isSafeInteger(existing.queueAttempt)
                    ? existing.queueAttempt
                    : 0;

                // Confirmed pre-provider failures and daily-allocation rejections
                // are safe to retry. The next queue attempt gets a fresh quota key.
                if (
                    queueAttempt > previousQueueAttempt &&
                    existing.status === "FAILED" &&
                    RETRYABLE_SAFE_QUEUE_FAILURES.has(existing.errorCode)
                ) {
                    const now = new Date().toISOString();
                    existing.status = "PROCESSING";
                    existing.phase = "CLAIMED";
                    existing.queueAttempt = queueAttempt;
                    existing.quotaAttempt = queueAttempt;
                    existing.reservationIds = [];
                    existing.attachment = null;
                    existing.assistantMessageId = null;
                    existing.errorCode = null;
                    existing.updatedAt = now;

                    await writeRecord(lockedIdentity, relativePath, existing);

                    return {
                        status: "CREATED",
                        created: true,
                        retriedAfterSafeFailure: true,
                        record: clone(existing)
                    };
                }

                // A worker may have disappeared before the provider was started.
                // Resume CLAIMED/QUOTA_RESERVED using the original quota attempt,
                // so a still-active reservation is reused instead of duplicated.
                if (
                    queueAttempt > previousQueueAttempt &&
                    existing.status === "PROCESSING" &&
                    ["CLAIMED", "QUOTA_RESERVED"].includes(existing.phase)
                ) {
                    existing.queueAttempt = queueAttempt;
                    existing.updatedAt = new Date().toISOString();
                    if (!Number.isSafeInteger(existing.quotaAttempt)) {
                        existing.quotaAttempt = previousQueueAttempt;
                    }

                    await writeRecord(lockedIdentity, relativePath, existing);

                    return {
                        status: "CREATED",
                        created: true,
                        resumedBeforeProviderStart: true,
                        record: clone(existing)
                    };
                }

                return {
                    status: publicClaimStatus(existing),
                    created: false,
                    record: clone(existing)
                };
            }

            const now = new Date().toISOString();

            const record = {
                version: JOURNAL_VERSION,
                requestId: identity.requestId,
                userId: identity.userId,
                chatId: identity.chatId,
                promptHash,
                status: "PROCESSING",
                phase: "CLAIMED",
                queueAttempt,
                quotaAttempt: queueAttempt,
                reservationIds: [],
                attachment: null,
                assistantMessageId: null,
                providerRequest: null,
                recoveryLease: null,
                errorCode: null,
                createdAt: now,
                updatedAt: now
            };

            await writeRecord(
                lockedIdentity,
                relativePath,
                record
            );

            return {
                status: "CREATED",
                created: true,
                record: clone(record)
            };
        });
    }

    async function recordImageGenerationProviderRequest(options) {
        const identity = validateIdentity(options || {});
        const incoming = options?.providerRequest;

        if (!isValidProviderRequest(incoming) || !incoming ||
            incoming.providerId !== "ai_horde" ||
            incoming.acceptedAt > Date.now() + 60000) {
            throw fail("AI_HORDE_PROVIDER_REQUEST_INVALID");
        }

        const providerRequest = {
            providerId: incoming.providerId,
            requestId: incoming.requestId,
            acceptedAt: incoming.acceptedAt
        };

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(lockedIdentity, relativePath);
            if (!record) {
                throw fail("IMAGE_REQUEST_NOT_FOUND");
            }

            if (record.providerRequest !== undefined && record.providerRequest !== null) {
                const existing = record.providerRequest;
                if (existing.providerId === providerRequest.providerId &&
                    existing.requestId === providerRequest.requestId &&
                    existing.acceptedAt === providerRequest.acceptedAt) {
                    return clone(record);
                }
                throw fail("IMAGE_REQUEST_PROVIDER_IDENTITY_CONFLICT");
            }

            if (record.status !== "PROCESSING" || record.phase !== "PROVIDER_STARTED") {
                throw fail("IMAGE_REQUEST_PROVIDER_PHASE_REQUIRED");
            }

            record.providerRequest = providerRequest;
            record.updatedAt = new Date().toISOString();

            await writeRecord(lockedIdentity, relativePath, record);
            return clone(record);
        });
    }

    async function recordImageGenerationProviderRequestAndClaimRecovery(options, leaseOptions = {}) {
        const identity = validateIdentity(options || {});
        const incoming = options?.providerRequest;

        if (
            !isValidProviderRequest(incoming) ||
            !incoming ||
            incoming.providerId !== "ai_horde" ||
            incoming.acceptedAt > Date.now() + 60000
        ) {
            throw fail("AI_HORDE_PROVIDER_REQUEST_INVALID");
        }

        if (!leaseOptions || typeof leaseOptions !== "object" || Array.isArray(leaseOptions)) {
            throw fail("INVALID_IMAGE_REQUEST_RECOVERY_LEASE_OPTIONS");
        }
        const leaseDurationMs = normalizeRecoveryLeaseDuration(leaseOptions.leaseDurationMs);
        const providerRequest = {
            providerId: incoming.providerId,
            requestId: incoming.requestId,
            acceptedAt: incoming.acceptedAt
        };

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(lockedIdentity, relativePath);
            if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");

            if (record.providerRequest !== undefined && record.providerRequest !== null) {
                const existing = record.providerRequest;
                if (
                    existing.providerId !== providerRequest.providerId ||
                    existing.requestId !== providerRequest.requestId ||
                    existing.acceptedAt !== providerRequest.acceptedAt
                ) {
                    throw fail("IMAGE_REQUEST_PROVIDER_IDENTITY_CONFLICT");
                }
            } else {
                if (record.status !== "PROCESSING" || record.phase !== "PROVIDER_STARTED") {
                    throw fail("IMAGE_REQUEST_PROVIDER_PHASE_REQUIRED");
                }
                record.providerRequest = providerRequest;
            }

            if (
                !["PROCESSING", "RECOVERY_REQUIRED"].includes(record.status) ||
                record.phase !== "PROVIDER_STARTED"
            ) {
                throw fail("IMAGE_REQUEST_RECOVERY_NOT_AVAILABLE");
            }

            const now = getRecoveryLeaseNow();
            if (record.recoveryLease && record.recoveryLease.expiresAt > now) {
                return Object.freeze({
                    claimed: false,
                    expiresAt: record.recoveryLease.expiresAt,
                    providerRequest: clone(record.providerRequest),
                    record: clone(record)
                });
            }

            const leaseToken = crypto.randomBytes(32).toString("base64url");
            const expiresAt = now + leaseDurationMs;
            if (!Number.isSafeInteger(expiresAt)) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_EXPIRY_INVALID");
            }

            record.recoveryLease = {
                tokenHash: hashRecoveryLeaseToken(leaseToken),
                expiresAt
            };
            record.status = "PROCESSING";
            record.errorCode = null;
            record.updatedAt = new Date(now).toISOString();
            await writeRecord(lockedIdentity, relativePath, record);

            return Object.freeze({
                claimed: true,
                leaseToken,
                expiresAt,
                providerRequest: clone(record.providerRequest),
                record: clone(record)
            });
        });
    }

    async function advanceImageGenerationRequest(options) {
        const identity = validateIdentity(options || {});
        const expectedPhase = options.expectedPhase;
        const nextPhase = options.nextPhase;
        const patch = options.patch || {};

        if (
            !PHASES.includes(expectedPhase) ||
            NEXT_PHASE[expectedPhase] !== nextPhase ||
            !patch ||
            typeof patch !== "object" ||
            Array.isArray(patch) ||
            Object.keys(patch).some(key => !PATCH_KEYS.has(key))
        ) {
            throw fail("INVALID_IMAGE_REQUEST_TRANSITION");
        }

        if (
            patch.reservationIds !== undefined &&
            (
                !Array.isArray(patch.reservationIds) ||
                patch.reservationIds.length < 1 ||
                patch.reservationIds.length > 10 ||
                patch.reservationIds.some(id =>
                    typeof id !== "string" || !UUID_PATTERN.test(id)
                ) ||
                new Set(patch.reservationIds).size !== patch.reservationIds.length
            )
        ) {
            throw fail("INVALID_IMAGE_REQUEST_RESERVATIONS");
        }

        if (
            nextPhase === "QUOTA_RESERVED" &&
            (
                !Array.isArray(patch.reservationIds) ||
                patch.reservationIds.length !== 1
            )
        ) {
            throw fail("IMAGE_REQUEST_QUOTA_RESERVATION_REQUIRED");
        }

        if (nextPhase === "IMAGE_STAGED" && !patch.attachment) {
            throw fail("IMAGE_REQUEST_ATTACHMENT_REQUIRED");
        }

        if (nextPhase === "CHAT_SAVED" && !patch.assistantMessageId) {
            throw fail("IMAGE_REQUEST_ASSISTANT_MESSAGE_REQUIRED");
        }

        if (
            patch.assistantMessageId !== undefined &&
            !UUID_PATTERN.test(patch.assistantMessageId)
        ) {
            throw fail("INVALID_IMAGE_REQUEST_ASSISTANT_MESSAGE_ID");
        }

        if (patch.attachment !== undefined) {
            const item = patch.attachment;

            if (
                !item ||
                typeof item !== "object" ||
                Array.isArray(item) ||
                !UUID_PATTERN.test(item.id) ||
                typeof item.name !== "string" ||
                !item.name.trim() ||
                item.name.length > 180 ||
                !["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) ||
                !Number.isSafeInteger(item.size) ||
                item.size <= 0 ||
                item.kind !== "image"
            ) {
                throw fail("INVALID_IMAGE_REQUEST_ATTACHMENT");
            }
        }

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(
                lockedIdentity,
                relativePath
            );

            if (!record) {
                throw fail("IMAGE_REQUEST_NOT_FOUND");
            }

            if (
                record.phase === "PROVIDER_STARTED" &&
                record.providerRequest?.providerId === "ai_horde" &&
                (
                    !record.recoveryLease ||
                    record.recoveryLease.expiresAt <= getRecoveryLeaseNow() ||
                    !recoveryLeaseTokenMatches(record.recoveryLease, options?.leaseToken)
                )
            ) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_LOST");
            }

            if (
                record.status !== "PROCESSING" ||
                record.phase !== expectedPhase
            ) {
                throw fail("IMAGE_REQUEST_PHASE_CONFLICT");
            }

            if (
                record.phase === "PROVIDER_STARTED" &&
                nextPhase === "IMAGE_STAGED" &&
                record.providerRequest?.providerId === "ai_horde"
            ) {
                // The external job is now durably staged; its polling lease is no longer needed.
                record.recoveryLease = null;
            }

            Object.assign(record, clone(patch));

            record.phase = nextPhase;
            record.status = nextPhase === "COMPLETED"
                ? "COMPLETED"
                : "PROCESSING";

            record.updatedAt = new Date().toISOString();

            await writeRecord(
                lockedIdentity,
                relativePath,
                record
            );

            return clone(record);
        });
    }

    async function failImageGenerationRequest(options) {
        const identity = validateIdentity(options || {});

        const errorCode =
            typeof options.errorCode === "string" &&
            /^[A-Z0-9_]{1,100}$/.test(options.errorCode)
                ? options.errorCode
                : "IMAGE_GENERATION_FAILED";

        const providerOutcomeKnownFailed =
            options.providerOutcomeKnownFailed === true;

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(
                lockedIdentity,
                relativePath
            );

            if (!record) {
                throw fail("IMAGE_REQUEST_NOT_FOUND");
            }

            if (
                record.phase === "PROVIDER_STARTED" &&
                record.providerRequest?.providerId === "ai_horde" &&
                (
                    !record.recoveryLease ||
                    record.recoveryLease.expiresAt <= getRecoveryLeaseNow() ||
                    !recoveryLeaseTokenMatches(record.recoveryLease, options?.leaseToken)
                )
            ) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_LOST");
            }

            if (record.status === "COMPLETED") {
                return clone(record);
            }

            const providerMayHaveRun =
                PHASES.indexOf(record.phase) >=
                PHASES.indexOf("PROVIDER_STARTED");

            record.status =
                providerMayHaveRun && !providerOutcomeKnownFailed
                    ? "RECOVERY_REQUIRED"
                    : "FAILED";

            record.errorCode = errorCode;
            record.updatedAt = new Date().toISOString();

            await writeRecord(
                lockedIdentity,
                relativePath,
                record
            );

            return clone(record);
        });
    }

    function getRecoveryLeaseNow() {
        const value = typeof dependencies.now === "function" ? dependencies.now() : Date.now();
        if (!Number.isSafeInteger(value) || value <= 0) {
            throw fail("IMAGE_REQUEST_RECOVERY_CLOCK_INVALID");
        }
        return value;
    }

    async function claimImageGenerationRecovery(options, leaseOptions = {}) {
        const identity = validateIdentity(options || {});
        if (!leaseOptions || typeof leaseOptions !== "object" || Array.isArray(leaseOptions)) {
            throw fail("INVALID_IMAGE_REQUEST_RECOVERY_LEASE_OPTIONS");
        }
        const leaseDurationMs = normalizeRecoveryLeaseDuration(leaseOptions.leaseDurationMs);

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(lockedIdentity, relativePath);
            if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");

            if (
                !["PROCESSING", "RECOVERY_REQUIRED"].includes(record.status) ||
                record.phase !== "PROVIDER_STARTED" ||
                record.providerRequest?.providerId !== "ai_horde"
            ) {
                throw fail("IMAGE_REQUEST_RECOVERY_NOT_AVAILABLE");
            }

            const now = getRecoveryLeaseNow();
            if (record.recoveryLease && record.recoveryLease.expiresAt > now) {
                return Object.freeze({
                    claimed: false,
                    expiresAt: record.recoveryLease.expiresAt
                });
            }

            const leaseToken = crypto.randomBytes(32).toString("base64url");
            const expiresAt = now + leaseDurationMs;
            if (!Number.isSafeInteger(expiresAt)) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_EXPIRY_INVALID");
            }

            record.recoveryLease = {
                tokenHash: hashRecoveryLeaseToken(leaseToken),
                expiresAt
            };
            record.status = "PROCESSING";
            record.errorCode = null;
            record.updatedAt = new Date(now).toISOString();
            await writeRecord(lockedIdentity, relativePath, record);

            return Object.freeze({
                claimed: true,
                leaseToken,
                expiresAt,
                providerRequest: clone(record.providerRequest),
                record: clone(record)
            });
        });
    }

    async function renewImageGenerationRecoveryLease(options) {
        const identity = validateIdentity(options || {});
        const leaseToken = validateRecoveryLeaseToken(options?.leaseToken);
        const leaseDurationMs = normalizeRecoveryLeaseDuration(options?.leaseDurationMs);

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(lockedIdentity, relativePath);
            if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");
            const now = getRecoveryLeaseNow();

            if (
                !["PROCESSING", "RECOVERY_REQUIRED"].includes(record.status) ||
                record.phase !== "PROVIDER_STARTED" ||
                !record.recoveryLease ||
                record.recoveryLease.expiresAt <= now ||
                !recoveryLeaseTokenMatches(record.recoveryLease, leaseToken)
            ) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_LOST");
            }

            const expiresAt = now + leaseDurationMs;
            if (!Number.isSafeInteger(expiresAt)) {
                throw fail("IMAGE_REQUEST_RECOVERY_LEASE_EXPIRY_INVALID");
            }
            record.recoveryLease.expiresAt = expiresAt;
            record.updatedAt = new Date(now).toISOString();
            await writeRecord(lockedIdentity, relativePath, record);

            return Object.freeze({ renewed: true, expiresAt });
        });
    }

    async function releaseImageGenerationRecoveryLease(options) {
        const identity = validateIdentity(options || {});
        const leaseToken = validateRecoveryLeaseToken(options?.leaseToken);

        return withRequestLock(options, async (lockedIdentity, relativePath) => {
            const record = await readRecord(lockedIdentity, relativePath);
            if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");

            if (!recoveryLeaseTokenMatches(record.recoveryLease, leaseToken)) {
                return Object.freeze({ released: false });
            }

            record.recoveryLease = null;
            record.updatedAt = new Date(getRecoveryLeaseNow()).toISOString();
            await writeRecord(lockedIdentity, relativePath, record);
            return Object.freeze({ released: true });
        });
    }
    async function getImageGenerationRequest(options) {
        return withRequestLock(options, async (identity, relativePath) => {
            const record = await readRecord(identity, relativePath);
            return record ? clone(record) : null;
        });
    }

    return Object.freeze({
        claimImageGenerationRequest,
        recordImageGenerationProviderRequest,
        recordImageGenerationProviderRequestAndClaimRecovery,
        claimImageGenerationRecovery,
        renewImageGenerationRecoveryLease,
        releaseImageGenerationRecoveryLease,
        advanceImageGenerationRequest,
        failImageGenerationRequest,
        getImageGenerationRequest
    });
}

module.exports = {
    createNeonImageGenerationRequestStore,
    getJournalRelativePath,
    IMAGE_GENERATION_REQUEST_PHASES: PHASES
};