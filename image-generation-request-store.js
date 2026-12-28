"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID_PATTERN = /^USER_\d{3,}$/;
const JOURNAL_VERSION = 1;
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_WAIT_MS = 15 * 1000;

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

function isValidProviderRequest(value) {
    if (value === undefined || value === null) return true;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value).sort();
    return keys.length === 3 &&
        keys[0] === "acceptedAt" &&
        keys[1] === "providerId" &&
        keys[2] === "requestId" &&
        value.providerId === "ai_horde" &&
        typeof value.requestId === "string" &&
        /^[A-Za-z0-9_-]{8,128}$/.test(value.requestId) &&
        Number.isSafeInteger(value.acceptedAt) &&
        value.acceptedAt > 0;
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

function getRecoveryLeaseNow() {
    const value = Date.now();
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw fail("IMAGE_REQUEST_RECOVERY_CLOCK_INVALID");
    }
    return value;
}

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateIdentity({ usersDirectory, userId, chatId, requestId }) {
    if (
        typeof usersDirectory !== "string" ||
        !usersDirectory.trim() ||
        typeof userId !== "string" ||
        !USER_ID_PATTERN.test(userId) ||
        typeof chatId !== "string" ||
        !UUID_PATTERN.test(chatId) ||
        typeof requestId !== "string" ||
        !UUID_PATTERN.test(requestId)
    ) {
        throw fail("INVALID_IMAGE_REQUEST_IDENTITY");
    }

    return {
        usersDirectory: path.resolve(usersDirectory),
        userId,
        chatId: chatId.toLowerCase(),
        requestId: requestId.toLowerCase()
    };
}

async function assertRealDirectory(directory, code) {
    let info;

    try {
        info = await fs.lstat(directory);
    } catch (error) {
        if (error.code === "ENOENT") throw fail(code);
        throw error;
    }

    if (!info.isDirectory() || info.isSymbolicLink()) {
        throw fail(code);
    }
}

async function getRequestPaths(identity) {
    await assertRealDirectory(identity.usersDirectory, "IMAGE_REQUEST_USERS_DIRECTORY_INVALID");

    const userDirectory = path.resolve(
        identity.usersDirectory,
        identity.userId
    );

    if (path.dirname(userDirectory) !== identity.usersDirectory) {
        throw fail("IMAGE_REQUEST_USER_PATH_INVALID");
    }

    await assertRealDirectory(userDirectory, "IMAGE_REQUEST_USER_DIRECTORY_INVALID");

    const requestDirectory = path.join(
        userDirectory,
        "image-generation-requests"
    );

    await fs.mkdir(requestDirectory, {
        recursive: true,
        mode: 0o700
    });

    await assertRealDirectory(
        requestDirectory,
        "IMAGE_REQUEST_DIRECTORY_INVALID"
    );

    const journalPath = path.join(
        requestDirectory,
        identity.requestId + ".json"
    );

    const lockDirectory = path.join(
        requestDirectory,
        identity.requestId + ".lock"
    );

    return { userDirectory, requestDirectory, journalPath, lockDirectory };
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function acquireDirectoryLock(lockDirectory) {
    const startedAt = Date.now();
    const ownerToken = crypto.randomUUID();
    const ownerPath = path.join(lockDirectory, "owner.json");

    while (Date.now() - startedAt < LOCK_WAIT_MS) {
        try {
            await fs.mkdir(lockDirectory, { mode: 0o700 });

            try {
                await fs.writeFile(
                    ownerPath,
                    JSON.stringify({
                        token: ownerToken,
                        pid: process.pid,
                        createdAt: new Date().toISOString()
                    }),
                    { encoding: "utf8", flag: "wx", mode: 0o600 }
                );
            } catch (error) {
                await fs.rm(lockDirectory, { recursive: true, force: true }).catch(() => {});
                throw error;
            }

            return async () => {
                try {
                    const owner = JSON.parse(
                        await fs.readFile(ownerPath, "utf8")
                    );

                    if (owner?.token === ownerToken) {
                        await fs.rm(lockDirectory, {
                            recursive: true,
                            force: true
                        });
                    }
                } catch (error) {
                    if (error.code !== "ENOENT") throw error;
                }
            };
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }

        let lockInfo;
        try {
            lockInfo = await fs.lstat(lockDirectory);
        } catch (error) {
            if (error.code === "ENOENT") continue;
            throw error;
        }

        if (!lockInfo.isDirectory() || lockInfo.isSymbolicLink()) {
            throw fail("IMAGE_REQUEST_LOCK_INVALID");
        }

        if (Date.now() - lockInfo.mtimeMs > LOCK_STALE_MS) {
            const stalePath = lockDirectory + ".stale-" + crypto.randomUUID();

            try {
                await fs.rename(lockDirectory, stalePath);
                await fs.rm(stalePath, { recursive: true, force: true });
            } catch (error) {
                if (!["ENOENT", "EEXIST", "ENOTEMPTY"].includes(error.code)) {
                    throw error;
                }
            }

            continue;
        }

        await delay(25 + Math.floor(Math.random() * 50));
    }

    throw fail("IMAGE_REQUEST_LOCK_TIMEOUT");
}

async function withRequestLock(paths, callback) {
    const release = await acquireDirectoryLock(paths.lockDirectory);

    try {
        return await callback();
    } finally {
        await release();
    }
}

function validateRecord(record, identity) {
    if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        record.version !== JOURNAL_VERSION ||
        record.requestId !== identity.requestId ||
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
            (typeof record.errorCode !== "string" || record.errorCode.length > 100)) ||
        (record.phase === "COMPLETED") !== (record.status === "COMPLETED") ||
        (["FAILED", "RECOVERY_REQUIRED"].includes(record.status) &&
            (typeof record.errorCode !== "string" || !record.errorCode))
    ) {
        throw fail("IMAGE_REQUEST_JOURNAL_INVALID");
    }

    if (record.attachment !== null) {
        const item = record.attachment;
        if (
            !item || typeof item !== "object" || Array.isArray(item) ||
            !UUID_PATTERN.test(item.id) ||
            typeof item.name !== "string" || !item.name.trim() || item.name.length > 180 ||
            !["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) ||
            !Number.isSafeInteger(item.size) || item.size <= 0 ||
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

async function readRecord(journalPath, identity) {
    let raw;

    try {
        const info = await fs.lstat(journalPath);
        if (!info.isFile() || info.isSymbolicLink()) {
            throw fail("IMAGE_REQUEST_JOURNAL_FILE_INVALID");
        }
        raw = await fs.readFile(journalPath, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }

    let record;
    try {
        record = JSON.parse(raw);
    } catch {
        throw fail("IMAGE_REQUEST_JOURNAL_CORRUPT");
    }

    return validateRecord(record, identity);
}

async function writeRecordAtomic(journalPath, record) {
    const temporaryPath = journalPath + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
    let handle;

    try {
        handle = await fs.open(temporaryPath, "wx", 0o600);
        await handle.writeFile(JSON.stringify(record, null, 2), "utf8");
        await handle.sync();
        await handle.close();
        handle = null;
        await fs.rename(temporaryPath, journalPath);
    } catch (error) {
        if (handle) await handle.close().catch(() => {});
        await fs.unlink(temporaryPath).catch(() => {});
        throw error;
    }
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

function publicClaimStatus(record) {
    if (record.status === "COMPLETED") return "COMPLETED";
    if (record.status === "FAILED") return "FAILED";
    if (record.status === "RECOVERY_REQUIRED") return "RECOVERY_REQUIRED";
    return "IN_PROGRESS";
}

async function claimImageGenerationRequest(options) {
    const identity = validateIdentity(options || {});
    const promptHash = hashPrompt(options.prompt);
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const existing = await readRecord(paths.journalPath, identity);

        if (existing) {
            if (existing.promptHash !== promptHash) {
                throw fail("IMAGE_REQUEST_IDEMPOTENCY_CONFLICT");
            }

            return {
                status: publicClaimStatus(existing),
                created: false,
                record: existing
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
            reservationIds: [],
            attachment: null,
            assistantMessageId: null,
            providerRequest: null,
            recoveryLease: null,
            errorCode: null,
            createdAt: now,
            updatedAt: now
        };

        await writeRecordAtomic(paths.journalPath, record);

        return {
            status: "CREATED",
            created: true,
            record
        };
    });
}

async function recordImageGenerationProviderRequest(options) {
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

    const providerRequest = {
        providerId: incoming.providerId,
        requestId: incoming.requestId,
        acceptedAt: incoming.acceptedAt
    };
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
        if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");

        if (record.providerRequest !== undefined && record.providerRequest !== null) {
            const existing = record.providerRequest;
            if (
                existing.providerId === providerRequest.providerId &&
                existing.requestId === providerRequest.requestId &&
                existing.acceptedAt === providerRequest.acceptedAt
            ) {
                return record;
            }
            throw fail("IMAGE_REQUEST_PROVIDER_IDENTITY_CONFLICT");
        }

        if (record.status !== "PROCESSING" || record.phase !== "PROVIDER_STARTED") {
            throw fail("IMAGE_REQUEST_PROVIDER_PHASE_REQUIRED");
        }

        record.providerRequest = providerRequest;
        record.updatedAt = new Date().toISOString();
        await writeRecordAtomic(paths.journalPath, record);
        return record;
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
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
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
                providerRequest: record.providerRequest,
                record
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
        await writeRecordAtomic(paths.journalPath, record);

        return Object.freeze({
            claimed: true,
            leaseToken,
            expiresAt,
            providerRequest: record.providerRequest,
            record
        });
    });
}

async function claimImageGenerationRecovery(options, leaseOptions = {}) {
    const identity = validateIdentity(options || {});
    if (!leaseOptions || typeof leaseOptions !== "object" || Array.isArray(leaseOptions)) {
        throw fail("INVALID_IMAGE_REQUEST_RECOVERY_LEASE_OPTIONS");
    }
    const leaseDurationMs = normalizeRecoveryLeaseDuration(leaseOptions.leaseDurationMs);
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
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
            return Object.freeze({ claimed: false, expiresAt: record.recoveryLease.expiresAt });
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
        await writeRecordAtomic(paths.journalPath, record);

        return Object.freeze({
            claimed: true,
            leaseToken,
            expiresAt,
            providerRequest: record.providerRequest,
            record
        });
    });
}

async function renewImageGenerationRecoveryLease(options) {
    const identity = validateIdentity(options || {});
    const leaseToken = validateRecoveryLeaseToken(options?.leaseToken);
    const leaseDurationMs = normalizeRecoveryLeaseDuration(options?.leaseDurationMs);
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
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
        await writeRecordAtomic(paths.journalPath, record);
        return Object.freeze({ renewed: true, expiresAt });
    });
}

async function releaseImageGenerationRecoveryLease(options) {
    const identity = validateIdentity(options || {});
    const leaseToken = validateRecoveryLeaseToken(options?.leaseToken);
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
        if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");
        if (!recoveryLeaseTokenMatches(record.recoveryLease, leaseToken)) {
            return Object.freeze({ released: false });
        }

        record.recoveryLease = null;
        record.updatedAt = new Date(getRecoveryLeaseNow()).toISOString();
        await writeRecordAtomic(paths.journalPath, record);
        return Object.freeze({ released: true });
    });
}

async function advanceImageGenerationRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);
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
        (!Array.isArray(patch.reservationIds) ||
            patch.reservationIds.length < 1 ||
            patch.reservationIds.length > 10 ||
            patch.reservationIds.some(id => typeof id !== "string" || !UUID_PATTERN.test(id)) ||
            new Set(patch.reservationIds).size !== patch.reservationIds.length)
    ) {
        throw fail("INVALID_IMAGE_REQUEST_RESERVATIONS");
    }

    if (nextPhase === "QUOTA_RESERVED" &&
        (!Array.isArray(patch.reservationIds) || patch.reservationIds.length !== 1)) {
        throw fail("IMAGE_REQUEST_QUOTA_RESERVATION_REQUIRED");
    }

    if (nextPhase === "IMAGE_STAGED" && !patch.attachment) {
        throw fail("IMAGE_REQUEST_ATTACHMENT_REQUIRED");
    }

    if (nextPhase === "CHAT_SAVED" && !patch.assistantMessageId) {
        throw fail("IMAGE_REQUEST_ASSISTANT_MESSAGE_REQUIRED");
    }

    if (patch.assistantMessageId !== undefined &&
        !UUID_PATTERN.test(patch.assistantMessageId)) {
        throw fail("INVALID_IMAGE_REQUEST_ASSISTANT_MESSAGE_ID");
    }

    if (patch.attachment !== undefined) {
        const item = patch.attachment;
        if (
            !item || typeof item !== "object" || Array.isArray(item) ||
            !UUID_PATTERN.test(item.id) ||
            typeof item.name !== "string" || !item.name.trim() || item.name.length > 180 ||
            !["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) ||
            !Number.isSafeInteger(item.size) || item.size <= 0 ||
            item.kind !== "image"
        ) {
            throw fail("INVALID_IMAGE_REQUEST_ATTACHMENT");
        }
    }

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
        if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");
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
        if (record.status !== "PROCESSING" || record.phase !== expectedPhase) {
            throw fail("IMAGE_REQUEST_PHASE_CONFLICT");
        }

        if (
            record.phase === "PROVIDER_STARTED" &&
            nextPhase === "IMAGE_STAGED" &&
            record.providerRequest?.providerId === "ai_horde"
        ) {
            record.recoveryLease = null;
        }
        Object.assign(record, patch);
        record.phase = nextPhase;
        record.status = nextPhase === "COMPLETED" ? "COMPLETED" : "PROCESSING";
        record.updatedAt = new Date().toISOString();

        await writeRecordAtomic(paths.journalPath, record);
        return record;
    });
}

async function failImageGenerationRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);
    const errorCode =
        typeof options.errorCode === "string" &&
        /^[A-Z0-9_]{1,100}$/.test(options.errorCode)
            ? options.errorCode
            : "IMAGE_GENERATION_FAILED";
    const providerOutcomeKnownFailed = options.providerOutcomeKnownFailed === true;

    return withRequestLock(paths, async () => {
        const record = await readRecord(paths.journalPath, identity);
        if (!record) throw fail("IMAGE_REQUEST_NOT_FOUND");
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
        if (record.status === "COMPLETED") return record;

        const providerMayHaveRun = PHASES.indexOf(record.phase) >= PHASES.indexOf("PROVIDER_STARTED");
        record.status = providerMayHaveRun && !providerOutcomeKnownFailed
            ? "RECOVERY_REQUIRED"
            : "FAILED";
        record.errorCode = errorCode;
        record.updatedAt = new Date().toISOString();

        await writeRecordAtomic(paths.journalPath, record);
        return record;
    });
}

async function getImageGenerationRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () =>
        readRecord(paths.journalPath, identity)
    );
}

module.exports = {
    claimImageGenerationRequest,
    recordImageGenerationProviderRequest,
    recordImageGenerationProviderRequestAndClaimRecovery,
    claimImageGenerationRecovery,
    renewImageGenerationRecoveryLease,
    releaseImageGenerationRecoveryLease,
    advanceImageGenerationRequest,
    failImageGenerationRequest,
    getImageGenerationRequest,
    IMAGE_GENERATION_REQUEST_PHASES: PHASES
};
