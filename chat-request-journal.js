"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const fsExt = require("fs-ext-extra-prebuilt");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID_PATTERN = /^USER_\d{3,}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

const JOURNAL_VERSION = 1;

const LOCK_WAIT_MS = 15 * 1000;
const MAX_FILES = 20;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

const PHASES = Object.freeze([
    "CLAIMED",
    "ATTACHMENTS_PREPARED",
    "QUOTA_RESERVED",
    "MODEL_STARTED",
    "MODEL_COMPLETED",
    "CHAT_SAVED",
    "QUOTA_COMMITTED",
    "COMPLETED"
]);

const NEXT_PHASES = Object.freeze({
    CLAIMED: new Set([
        "ATTACHMENTS_PREPARED",
        "MODEL_STARTED"
    ]),
    ATTACHMENTS_PREPARED: new Set([
        "QUOTA_RESERVED"
    ]),
    QUOTA_RESERVED: new Set([
        "MODEL_STARTED"
    ]),
    MODEL_STARTED: new Set([
        "MODEL_COMPLETED"
    ]),
    MODEL_COMPLETED: new Set([
        "CHAT_SAVED"
    ]),
    CHAT_SAVED: new Set([
        "QUOTA_COMMITTED",
        "COMPLETED"
    ]),
    QUOTA_COMMITTED: new Set([
        "COMPLETED"
    ]),
    COMPLETED: new Set()
});

const PATCH_KEYS = new Set([
    "transactionId",
    "quotaReservationId",
    "attachments",
    "response"
]);

const TERMINAL_STATUSES = new Set([
    "COMPLETED",
    "FAILED",
    "RECOVERY_REQUIRED"
]);

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function isUuid(value) {
    return (
        typeof value === "string" &&
        UUID_PATTERN.test(value)
    );
}

function sha256(value) {
    return crypto
        .createHash("sha256")
        .update(value)
        .digest("hex");
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function validateIdentity(options) {
    if (
        !options ||
        typeof options !== "object" ||
        typeof options.usersDirectory !== "string" ||
        !options.usersDirectory.trim() ||
        typeof options.userId !== "string" ||
        !USER_ID_PATTERN.test(options.userId) ||
        !isUuid(options.chatId) ||
        !isUuid(options.requestId)
    ) {
        throw fail("INVALID_CHAT_REQUEST_IDENTITY");
    }

    return {
        usersDirectory: path.resolve(options.usersDirectory),
        userId: options.userId,
        chatId: options.chatId.toLowerCase(),
        requestId: options.requestId.toLowerCase()
    };
}

async function lstatOrNull(filePath) {
    try {
        return await fsp.lstat(filePath);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

async function assertRealDirectory(directory, code) {
    const info = await lstatOrNull(directory);

    if (
        !info ||
        !info.isDirectory() ||
        info.isSymbolicLink()
    ) {
        throw fail(code);
    }

    return info;
}

async function getRequestPaths(identity) {
    await assertRealDirectory(
        identity.usersDirectory,
        "CHAT_REQUEST_USERS_DIRECTORY_INVALID"
    );

    const userDirectory = path.resolve(
        identity.usersDirectory,
        identity.userId
    );

    if (
        path.dirname(userDirectory) !==
        identity.usersDirectory
    ) {
        throw fail("CHAT_REQUEST_USER_PATH_INVALID");
    }

    const existingUserDirectory = await lstatOrNull(userDirectory);

    if (!existingUserDirectory) {
        try {
            await fsp.mkdir(userDirectory, {
                recursive: false,
                mode: 0o700
            });
        } catch (error) {
            if (error?.code !== "EEXIST") {
                throw error;
            }
        }
    }

    await assertRealDirectory(
        userDirectory,
        "CHAT_REQUEST_USER_DIRECTORY_INVALID"
    );

    const requestDirectory = path.join(
        userDirectory,
        "chat-requests"
    );

    await fsp.mkdir(requestDirectory, {
        recursive: true,
        mode: 0o700
    });

    await assertRealDirectory(
        requestDirectory,
        "CHAT_REQUEST_DIRECTORY_INVALID"
    );

    return {
        userDirectory,
        requestDirectory,
        journalPath: path.join(
            requestDirectory,
            identity.requestId + ".json"
        ),
        lockFilePath: path.join(
            requestDirectory,
            identity.requestId + ".lockfile"
        )
    };
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const localLockQueues = new Map();

function isLockBusy(error) {
    return error?.code === "EWOULDBLOCK" ||
        error?.code === "EAGAIN";
}

function lockNativeFile(fd) {
    if (process.platform === "win32") {
        const flags =
            fsExt.constants.LOCKFILE_EXCLUSIVE_LOCK |
            fsExt.constants.LOCKFILE_FAIL_IMMEDIATELY;

        return fsExt.lockFileExSync(
            fd,
            flags,
            0,
            0,
            1,
            0
        );
    }

    if (
        process.platform === "linux" ||
        process.platform === "darwin"
    ) {
        return fsExt.flockSync(fd, "exnb");
    }

    throw fail("CHAT_REQUEST_LOCK_PLATFORM_UNSUPPORTED");
}

function unlockNativeFile(fd) {
    if (process.platform === "win32") {
        return fsExt.unlockFileExSync(
            fd,
            0,
            0,
            1,
            0
        );
    }

    if (
        process.platform === "linux" ||
        process.platform === "darwin"
    ) {
        return fsExt.flockSync(fd, "un");
    }

    throw fail("CHAT_REQUEST_LOCK_PLATFORM_UNSUPPORTED");
}

function createLocalLockRelease(lockFilePath, queue) {
    let released = false;

    return () => {
        if (released) return;
        released = true;

        const next = queue.waiters.shift();

        if (next) {
            clearTimeout(next.timer);
            next.resolve(
                createLocalLockRelease(lockFilePath, queue)
            );
            return;
        }

        if (localLockQueues.get(lockFilePath) === queue) {
            localLockQueues.delete(lockFilePath);
        }
    };
}

function acquireLocalLock(lockFilePath, deadline) {
    let queue = localLockQueues.get(lockFilePath);

    if (!queue) {
        queue = {
            waiters: []
        };

        localLockQueues.set(lockFilePath, queue);

        return Promise.resolve(
            createLocalLockRelease(lockFilePath, queue)
        );
    }

    const remaining = deadline - Date.now();

    if (remaining <= 0) {
        return Promise.reject(
            fail("CHAT_REQUEST_LOCK_TIMEOUT")
        );
    }

    return new Promise((resolve, reject) => {
        const waiter = {
            resolve,
            timer: null
        };

        waiter.timer = setTimeout(() => {
            const index = queue.waiters.indexOf(waiter);

            if (index !== -1) {
                queue.waiters.splice(index, 1);
            }

            reject(fail("CHAT_REQUEST_LOCK_TIMEOUT"));
        }, remaining);

        queue.waiters.push(waiter);
    });
}

async function openPersistentLockFile(lockFilePath) {
    const before = await lstatOrNull(lockFilePath);

    if (
        before &&
        (!before.isFile() || before.isSymbolicLink())
    ) {
        throw fail("CHAT_REQUEST_LOCK_INVALID");
    }

    let handle;

    try {
        handle = await fsp.open(
            lockFilePath,
            fs.constants.O_CREAT | fs.constants.O_RDWR,
            0o600
        );

        const openedInfo = await handle.stat();
        const currentInfo = await lstatOrNull(lockFilePath);

        if (
            !openedInfo.isFile() ||
            !currentInfo ||
            !currentInfo.isFile() ||
            currentInfo.isSymbolicLink()
        ) {
            throw fail("CHAT_REQUEST_LOCK_INVALID");
        }

        return handle;
    } catch (error) {
        if (handle) {
            await handle.close().catch(() => {});
        }

        throw error;
    }
}

async function acquireFileLock(lockFilePath) {
    const deadline = Date.now() + LOCK_WAIT_MS;

    const releaseLocal = await acquireLocalLock(
        lockFilePath,
        deadline
    );

    let localReleased = false;
    let handle = null;
    let nativeLocked = false;

    const releaseLocalOnce = () => {
        if (localReleased) return;
        localReleased = true;
        releaseLocal();
    };

    try {
        handle = await openPersistentLockFile(lockFilePath);

        while (Date.now() < deadline) {
            try {
                lockNativeFile(handle.fd);
                nativeLocked = true;
                break;
            } catch (error) {
                if (!isLockBusy(error)) {
                    throw error;
                }
            }

            const remaining = deadline - Date.now();

            if (remaining <= 0) break;

            await delay(
                Math.min(
                    25 + Math.floor(Math.random() * 50),
                    remaining
                )
            );
        }

        if (!nativeLocked) {
            throw fail("CHAT_REQUEST_LOCK_TIMEOUT");
        }

        return async () => {
            try {
                unlockNativeFile(handle.fd);
                nativeLocked = false;
            } finally {
                try {
                    await handle.close();
                } finally {
                    releaseLocalOnce();
                }
            }
        };

    } catch (error) {
        if (handle) {
            if (nativeLocked) {
                try {
                    unlockNativeFile(handle.fd);
                } catch (unlockError) {
                    error.unlockError = unlockError;
                }
            }

            await handle.close().catch(() => {});
        }

        releaseLocalOnce();

        throw error;
    }
}

async function withRequestLock(paths, callback) {
    const release = await acquireFileLock(
        paths.lockFilePath
    );

    try {
        return await callback();
    } finally {
        await release();
    }
}
async function hashStagedFile(file) {
    const sourcePath = path.resolve(file.tempPath);
    const before = await lstatOrNull(sourcePath);

    if (
        !before ||
        !before.isFile() ||
        before.isSymbolicLink() ||
        before.size !== file.size
    ) {
        throw fail("CHAT_REQUEST_STAGED_FILE_INVALID");
    }

    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(sourcePath);

    try {
        for await (const chunk of stream) {
            hash.update(chunk);
        }
    } catch {
        throw fail("CHAT_REQUEST_FILE_HASH_FAILED");
    }

    const after = await lstatOrNull(sourcePath);

    if (
        !after ||
        !after.isFile() ||
        after.isSymbolicLink() ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs
    ) {
        throw fail("CHAT_REQUEST_FILE_CHANGED");
    }

    return hash.digest("hex");
}

async function buildRequestFingerprint(options) {
    const messageText = options.messageText;

    if (
        typeof messageText !== "string" ||
        !messageText.trim()
    ) {
        throw fail("INVALID_CHAT_REQUEST_MESSAGE");
    }

    const suppliedHistory = options.history === undefined
        ? [{ role: "user", text: messageText }]
        : options.history;

    if (
        !Array.isArray(suppliedHistory) ||
        suppliedHistory.length < 1 ||
        suppliedHistory.length > 20
    ) {
        throw fail("INVALID_CHAT_REQUEST_HISTORY");
    }

    const normalizedHistory = suppliedHistory.map(item => {
        if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            !["user", "assistant"].includes(item.role) ||
            typeof item.text !== "string" ||
            !item.text.trim()
        ) {
            throw fail("INVALID_CHAT_REQUEST_HISTORY");
        }

        return {
            role: item.role,
            text: item.text.normalize("NFC").trim()
        };
    });

    const finalHistoryMessage =
        normalizedHistory[normalizedHistory.length - 1];

    if (
        finalHistoryMessage.role !== "user" ||
        finalHistoryMessage.text !==
            messageText.normalize("NFC").trim()
    ) {
        throw fail("CHAT_REQUEST_HISTORY_MESSAGE_MISMATCH");
    }

    const files = options.files === undefined
        ? []
        : options.files;

    if (!Array.isArray(files) || files.length > MAX_FILES) {
        throw fail("INVALID_CHAT_REQUEST_FILES");
    }

    const stagingDirectory = files.length > 0
        ? path.resolve(options.stagingDirectory || "")
        : null;

    if (files.length > 0 && !options.stagingDirectory) {
        throw fail("CHAT_REQUEST_STAGING_DIRECTORY_REQUIRED");
    }

    const manifest = [];
    const seenIds = new Set();
    const seenIndexes = new Set();

    for (let i = 0; i < files.length; i++) {
        const file = files[i];

        if (
            !file ||
            typeof file !== "object" ||
            !isUuid(file.id) ||
            seenIds.has(file.id.toLowerCase()) ||
            typeof file.originalName !== "string" ||
            !file.originalName.trim() ||
            file.originalName.length > 255 ||
            typeof file.extension !== "string" ||
            !/^[a-z0-9]{1,12}$/i.test(file.extension) ||
            typeof file.kind !== "string" ||
            !/^[a-z0-9_-]{1,32}$/i.test(file.kind) ||
            typeof file.mimeType !== "string" ||
            !file.mimeType.trim() ||
            file.mimeType.length > 128 ||
            !Number.isSafeInteger(file.size) ||
            file.size <= 0 ||
            !Number.isSafeInteger(file.index) ||
            file.index < 0 ||
            seenIndexes.has(file.index) ||
            typeof file.tempPath !== "string"
        ) {
            throw fail("INVALID_CHAT_REQUEST_FILE_METADATA");
        }

        seenIds.add(file.id.toLowerCase());
        seenIndexes.add(file.index);

        const sourcePath = path.resolve(file.tempPath);
        const expectedPath = path.join(
            stagingDirectory,
            file.id + ".upload"
        );

        if (
            path.dirname(sourcePath) !== stagingDirectory ||
            sourcePath !== expectedPath
        ) {
            throw fail("CHAT_REQUEST_STAGING_PATH_INVALID");
        }

        const contentHash = await hashStagedFile(file);

        manifest.push({
            index: file.index,
            name: file.originalName.normalize("NFC"),
            extension: file.extension.toLowerCase(),
            kind: file.kind.toLowerCase(),
            mimeType: file.mimeType.toLowerCase(),
            size: file.size,
            sha256: contentHash
        });
    }

    manifest.sort((a, b) => a.index - b.index);

    const canonical = JSON.stringify({
        version: JOURNAL_VERSION,
        chatId: options.chatId.toLowerCase(),
        history: normalizedHistory,
        message: messageText.normalize("NFC").trim(),
        files: manifest
    });

    return {
        fingerprint: sha256(canonical),
        fileManifest: manifest
    };
}

function validateAttachment(item) {
    return (
        !!item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        isUuid(item.id) &&
        typeof item.name === "string" &&
        !!item.name.trim() &&
        item.name.length <= 255 &&
        typeof item.mimeType === "string" &&
        !!item.mimeType.trim() &&
        item.mimeType.length <= 128 &&
        Number.isSafeInteger(item.size) &&
        item.size > 0 &&
        typeof item.kind === "string" &&
        /^[a-z0-9_-]{1,32}$/i.test(item.kind)
    );
}

function normalizeResponse(response) {
    if (
        !response ||
        typeof response !== "object" ||
        Array.isArray(response) ||
        response.success !== true ||
        typeof response.reply !== "string" ||
        !response.reply.trim()
    ) {
        throw fail("INVALID_CHAT_REQUEST_RESPONSE");
    }

    const attachments = response.attachments === undefined
        ? []
        : response.attachments;

    if (
        !Array.isArray(attachments) ||
        attachments.length > MAX_FILES ||
        attachments.some(item => !validateAttachment(item))
    ) {
        throw fail("INVALID_CHAT_REQUEST_RESPONSE_ATTACHMENTS");
    }

    const normalized = {
        success: true,
        reply: response.reply,
        attachments: attachments.map(item => ({
            id: item.id.toLowerCase(),
            name: item.name,
            mimeType: item.mimeType,
            size: item.size,
            kind: item.kind
        }))
    };

    const serialized = JSON.stringify(normalized);

    if (
        Buffer.byteLength(serialized, "utf8") >
        MAX_RESPONSE_BYTES
    ) {
        throw fail("CHAT_REQUEST_RESPONSE_TOO_LARGE");
    }

    return JSON.parse(serialized);
}

function validateFileManifest(manifest) {
    return (
        Array.isArray(manifest) &&
        manifest.length <= MAX_FILES &&
        manifest.every(item =>
            item &&
            Number.isSafeInteger(item.index) &&
            item.index >= 0 &&
            typeof item.name === "string" &&
            typeof item.extension === "string" &&
            typeof item.kind === "string" &&
            typeof item.mimeType === "string" &&
            Number.isSafeInteger(item.size) &&
            item.size > 0 &&
            typeof item.sha256 === "string" &&
            SHA256_PATTERN.test(item.sha256)
        )
    );
}

function validateRecord(record, identity) {
    if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        record.version !== JOURNAL_VERSION ||
        record.requestId !== identity.requestId ||
        record.userId !== identity.userId ||
        record.chatId !== identity.chatId ||
        typeof record.fingerprint !== "string" ||
        !SHA256_PATTERN.test(record.fingerprint) ||
        !PHASES.includes(record.phase) ||
        !["PROCESSING", "COMPLETED", "FAILED", "RECOVERY_REQUIRED"].includes(record.status) ||
        !validateFileManifest(record.fileManifest) ||
        (record.transactionId !== null && !isUuid(record.transactionId)) ||
        (record.quotaReservationId !== null && !isUuid(record.quotaReservationId)) ||
        (record.errorCode !== null &&
            (typeof record.errorCode !== "string" || !/^[A-Z0-9_]{1,100}$/.test(record.errorCode))) ||
        typeof record.createdAt !== "string" ||
        !Number.isFinite(Date.parse(record.createdAt)) ||
        typeof record.updatedAt !== "string" ||
        !Number.isFinite(Date.parse(record.updatedAt)) ||
        (record.phase === "COMPLETED") !== (record.status === "COMPLETED") ||
        (["FAILED", "RECOVERY_REQUIRED"].includes(record.status) &&
            (typeof record.errorCode !== "string" || !record.errorCode))
    ) {
        throw fail("CHAT_REQUEST_JOURNAL_INVALID");
    }

    if (record.attachments !== null) {
        if (
            !Array.isArray(record.attachments) ||
            record.attachments.length > MAX_FILES ||
            record.attachments.some(item => !validateAttachment(item))
        ) {
            throw fail("CHAT_REQUEST_JOURNAL_INVALID");
        }
    }

    if (record.response !== null) {
        try {
            normalizeResponse(record.response);
        } catch {
            throw fail("CHAT_REQUEST_JOURNAL_INVALID");
        }
    }

    return record;
}

async function readRecord(journalPath, identity) {
    let raw;

    try {
        const info = await fsp.lstat(journalPath);

        if (!info.isFile() || info.isSymbolicLink()) {
            throw fail("CHAT_REQUEST_JOURNAL_FILE_INVALID");
        }

        raw = await fsp.readFile(journalPath, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }

    let record;

    try {
        record = JSON.parse(raw);
    } catch {
        throw fail("CHAT_REQUEST_JOURNAL_CORRUPT");
    }

    return validateRecord(record, identity);
}

async function writeRecordAtomic(journalPath, record) {
    const temporaryPath =
        journalPath + "." + process.pid + "." +
        crypto.randomUUID() + ".tmp";

    let handle;

    try {
        handle = await fsp.open(
            temporaryPath,
            "wx",
            0o600
        );

        await handle.writeFile(
            JSON.stringify(record, null, 2),
            "utf8"
        );

        await handle.sync();
        await handle.close();
        handle = null;

        await fsp.rename(
            temporaryPath,
            journalPath
        );

    } catch (error) {
        if (handle) {
            await handle.close().catch(() => {});
        }

        await fsp.unlink(temporaryPath).catch(() => {});
        throw error;
    }
}

function publicStatus(record) {
    if (record.status === "COMPLETED") return "COMPLETED";
    if (record.status === "FAILED") return "FAILED";
    if (record.status === "RECOVERY_REQUIRED") return "RECOVERY_REQUIRED";
    return "IN_PROGRESS";
}

async function claimChatRequest(options) {
    const identity = validateIdentity(options || {});

    const fingerprintData = await buildRequestFingerprint({
        chatId: identity.chatId,
        messageText: options.messageText,
        history: options.history,
        files: options.files,
        stagingDirectory: options.stagingDirectory
    });

    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const existing = await readRecord(
            paths.journalPath,
            identity
        );

        if (existing) {
            if (
                existing.fingerprint !==
                fingerprintData.fingerprint
            ) {
                throw fail("IDEMPOTENCY_KEY_CONFLICT");
            }

            return {
                status: publicStatus(existing),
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
            fingerprint: fingerprintData.fingerprint,
            fileManifest: fingerprintData.fileManifest,
            status: "PROCESSING",
            phase: "CLAIMED",
            transactionId: null,
            quotaReservationId: null,
            attachments: null,
            response: null,
            errorCode: null,
            createdAt: now,
            updatedAt: now
        };

        await writeRecordAtomic(
            paths.journalPath,
            record
        );

        return {
            status: "CREATED",
            created: true,
            record: clone(record)
        };
    });
}

async function advanceChatRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);

    const expectedPhase = options.expectedPhase;
    const nextPhase = options.nextPhase;
    const patch = options.patch || {};

    if (
        !PHASES.includes(expectedPhase) ||
        !PHASES.includes(nextPhase) ||
        !NEXT_PHASES[expectedPhase]?.has(nextPhase) ||
        !patch ||
        typeof patch !== "object" ||
        Array.isArray(patch) ||
        Object.keys(patch).some(key => !PATCH_KEYS.has(key))
    ) {
        throw fail("INVALID_CHAT_REQUEST_TRANSITION");
    }

    if (
        patch.transactionId !== undefined &&
        !isUuid(patch.transactionId)
    ) {
        throw fail("INVALID_CHAT_REQUEST_TRANSACTION_ID");
    }

    if (
        patch.quotaReservationId !== undefined &&
        !isUuid(patch.quotaReservationId)
    ) {
        throw fail("INVALID_CHAT_REQUEST_QUOTA_ID");
    }

    if (
        patch.attachments !== undefined &&
        (
            !Array.isArray(patch.attachments) ||
            patch.attachments.length > MAX_FILES ||
            patch.attachments.some(item => !validateAttachment(item))
        )
    ) {
        throw fail("INVALID_CHAT_REQUEST_ATTACHMENTS");
    }

    let normalizedResponse;

    if (patch.response !== undefined) {
        normalizedResponse = normalizeResponse(patch.response);
    }

    if (
        nextPhase === "ATTACHMENTS_PREPARED" &&
        !patch.transactionId
    ) {
        throw fail("CHAT_REQUEST_TRANSACTION_ID_REQUIRED");
    }

    if (
        nextPhase === "QUOTA_RESERVED" &&
        !patch.quotaReservationId
    ) {
        throw fail("CHAT_REQUEST_QUOTA_ID_REQUIRED");
    }

    if (
        nextPhase === "MODEL_COMPLETED" &&
        !normalizedResponse
    ) {
        throw fail("CHAT_REQUEST_RESPONSE_REQUIRED");
    }

    return withRequestLock(paths, async () => {
        const record = await readRecord(
            paths.journalPath,
            identity
        );

        if (!record) {
            throw fail("CHAT_REQUEST_NOT_FOUND");
        }

        if (
            record.status !== "PROCESSING" ||
            record.phase !== expectedPhase
        ) {
            throw fail("CHAT_REQUEST_PHASE_CONFLICT");
        }

        Object.assign(record, patch);

        if (normalizedResponse) {
            record.response = normalizedResponse;
        }

        record.phase = nextPhase;
        record.status =
            nextPhase === "COMPLETED"
                ? "COMPLETED"
                : "PROCESSING";

        record.errorCode = null;
        record.updatedAt = new Date().toISOString();

        if (
            nextPhase === "CHAT_SAVED" &&
            !record.response
        ) {
            throw fail("CHAT_REQUEST_RESPONSE_REQUIRED");
        }

        if (
            nextPhase === "COMPLETED" &&
            !record.response
        ) {
            throw fail("CHAT_REQUEST_RESPONSE_REQUIRED");
        }

        await writeRecordAtomic(
            paths.journalPath,
            record
        );

        return clone(record);
    });
}

async function failChatRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);

    const errorCode =
        typeof options.errorCode === "string" &&
        /^[A-Z0-9_]{1,100}$/.test(options.errorCode)
            ? options.errorCode
            : "CHAT_REQUEST_FAILED";

    const providerOutcomeKnownFailed =
        options.providerOutcomeKnownFailed === true;

    const cleanupFailed = options.cleanupFailed === true;

    return withRequestLock(paths, async () => {
        const record = await readRecord(
            paths.journalPath,
            identity
        );

        if (!record) {
            throw fail("CHAT_REQUEST_NOT_FOUND");
        }

        if (record.status === "COMPLETED") {
            return clone(record);
        }

        const providerPhaseStarted = [
            "MODEL_STARTED",
            "MODEL_COMPLETED",
            "CHAT_SAVED",
            "QUOTA_COMMITTED"
        ].includes(record.phase);

        record.status =
            cleanupFailed ||
            (providerPhaseStarted && !providerOutcomeKnownFailed) ||
            ["MODEL_COMPLETED", "CHAT_SAVED", "QUOTA_COMMITTED"].includes(record.phase)
                ? "RECOVERY_REQUIRED"
                : "FAILED";

        record.errorCode = errorCode;
        record.updatedAt = new Date().toISOString();

        await writeRecordAtomic(
            paths.journalPath,
            record
        );

        return clone(record);
    });
}

async function getChatRequest(options) {
    const identity = validateIdentity(options || {});
    const paths = await getRequestPaths(identity);

    return withRequestLock(paths, async () => {
        const record = await readRecord(
            paths.journalPath,
            identity
        );

        return record ? clone(record) : null;
    });
}

module.exports = {
    claimChatRequest,
    advanceChatRequest,
    failChatRequest,
    getChatRequest,
    buildRequestFingerprint,
    CHAT_REQUEST_PHASES: PHASES
};