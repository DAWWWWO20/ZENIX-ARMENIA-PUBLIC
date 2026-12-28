"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const EXTENSION_PATTERN = /^[a-z0-9]{1,12}$/;
const JOURNAL_SCHEMA_VERSION = 1;
const JOURNAL_DIRECTORY = path.join(".zenix-transactions", "chat");
const SNAPSHOT_FILES = Object.freeze({
    chatHistory: "chat-history.snapshot",
    chats: "chats.snapshot",
    history: "history.snapshot"
});

const STATES = Object.freeze([
    "PREPARED",
    "FILES_SAVED",
    "CHAT_SAVED",
    "QUOTA_COMMITTED",
    "COMMITTED",
    "ROLLING_BACK",
    "ROLLED_BACK"
]);

const NEXT_STATES = Object.freeze({
    PREPARED: new Set(["FILES_SAVED", "ROLLING_BACK"]),
    FILES_SAVED: new Set(["CHAT_SAVED", "ROLLING_BACK"]),
    CHAT_SAVED: new Set(["QUOTA_COMMITTED", "ROLLING_BACK"]),
    QUOTA_COMMITTED: new Set(["COMMITTED", "ROLLING_BACK"]),
    COMMITTED: new Set(),
    ROLLING_BACK: new Set(["ROLLED_BACK"]),
    ROLLED_BACK: new Set()
});

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function isUuid(value) {
    return typeof value === "string" && UUID_PATTERN.test(value);
}

function isInside(root, target) {
    const relative = path.relative(root, target);
    return relative === "" || (
        relative !== ".." &&
        !relative.startsWith(".." + path.sep) &&
        !path.isAbsolute(relative)
    );
}

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function lstatOrNull(filePath) {
    try {
        return await fs.lstat(filePath);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

async function assertDirectory(directory, code) {
    const info = await lstatOrNull(directory);
    if (!info || !info.isDirectory() || info.isSymbolicLink()) {
        throw fail(code);
    }
    return info;
}

async function assertRegularFile(filePath, code) {
    const info = await lstatOrNull(filePath);
    if (!info || !info.isFile() || info.isSymbolicLink()) {
        throw fail(code);
    }
    return info;
}

async function writeExclusiveAndSync(filePath, data) {
    let handle;
    try {
        handle = await fs.open(filePath, "wx", 0o600);
        await handle.writeFile(data);
        await handle.sync();
    } finally {
        if (handle) await handle.close();
    }
}

async function atomicWriteFile(filePath, data) {
    const parent = path.dirname(filePath);
    await assertDirectory(parent, "JOURNAL_TARGET_DIRECTORY_INVALID");

    const existing = await lstatOrNull(filePath);
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
        throw fail("JOURNAL_TARGET_FILE_INVALID");
    }

    const temporaryPath = filePath + ".tmp-" + process.pid + "-" + crypto.randomUUID();
    try {
        await writeExclusiveAndSync(temporaryPath, data);
        await fs.rename(temporaryPath, filePath);
    } catch (error) {
        try {
            await fs.unlink(temporaryPath);
        } catch (cleanupError) {
            if (cleanupError.code !== "ENOENT") {
                error.cleanupError = cleanupError;
            }
        }
        throw error;
    }
}

function getTargetPaths(userDirectory, chatId) {
    return {
        chatHistory: path.join(userDirectory, "chats", chatId + ".json"),
        chats: path.join(userDirectory, "chats.json"),
        history: path.join(userDirectory, "history.json")
    };
}

function getTransactionRoot(userDirectory) {
    return path.join(userDirectory, JOURNAL_DIRECTORY);
}

function getJournalPath(userDirectory, transactionId) {
    return path.join(
        getTransactionRoot(userDirectory),
        transactionId,
        "journal.json"
    );
}

function normalizeRelativePath(value, root, code) {
    if (typeof value !== "string" || !value || path.isAbsolute(value)) {
        throw fail(code);
    }
    const resolved = path.resolve(root, value);
    if (!isInside(root, resolved) || resolved === root) {
        throw fail(code);
    }
    return resolved;
}

async function snapshotFile(sourcePath, snapshotPath) {
    const info = await lstatOrNull(sourcePath);
    if (!info) {
        return {
            exists: false,
            file: null,
            size: 0,
            sha256: null
        };
    }

    if (!info.isFile() || info.isSymbolicLink()) {
        throw fail("CHAT_TRANSACTION_SOURCE_FILE_INVALID");
    }

    const content = await fs.readFile(sourcePath);
    await writeExclusiveAndSync(snapshotPath, content);

    return {
        exists: true,
        file: path.basename(snapshotPath),
        size: content.length,
        sha256: sha256(content)
    };
}

async function prepareChatTransaction(options) {
    if (!options || typeof options !== "object") {
        throw fail("INVALID_CHAT_TRANSACTION_OPTIONS");
    }

    if (typeof options.userDirectory !== "string" || !options.userDirectory.trim()) {
        throw fail("INVALID_CHAT_TRANSACTION_USER_DIRECTORY");
    }

    const userDirectory = path.resolve(options.userDirectory);
    const chatId = options.chatId;
    const files = options.files;
    const storageProvider = options.storageProvider ?? null;
    const storageUserId = storageProvider === "neon-s3-user-file" ? options.userId : null;
    if (
        storageProvider !== null &&
        storageProvider !== "neon-s3-user-file"
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_STORAGE_PROVIDER");
    }
    if (
        storageProvider === "neon-s3-user-file" &&
        !/^USER_[0-9]{3,}$/.test(storageUserId || "")
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_STORAGE_USER");
    }
    const stagingDirectory = path.resolve(options.stagingDirectory || "");
    const quotaReservationId = options.quotaReservationId ?? null;
    const transactionId = options.transactionId || crypto.randomUUID();

    if (!userDirectory || !isUuid(chatId) || !isUuid(transactionId)) {
        throw fail("INVALID_CHAT_TRANSACTION_IDENTITY");
    }
    if (!Array.isArray(files) || files.length < 1 || files.length > 20) {
        throw fail("INVALID_CHAT_TRANSACTION_FILES");
    }
    if (quotaReservationId !== null && !isUuid(quotaReservationId)) {
        throw fail("INVALID_CHAT_TRANSACTION_QUOTA_ID");
    }

    await assertDirectory(userDirectory, "USER_STORAGE_NOT_INITIALIZED");

    const chatsDirectory = path.join(userDirectory, "chats");
    const attachmentsDirectory = path.join(userDirectory, "attachments");
    const stagingRoot = path.join(attachmentsDirectory, ".staging");

    await assertDirectory(chatsDirectory, "CHAT_STORAGE_NOT_INITIALIZED");
    await assertDirectory(attachmentsDirectory, "ATTACHMENT_STORAGE_NOT_INITIALIZED");
    await assertDirectory(stagingRoot, "ATTACHMENT_STAGING_ROOT_NOT_FOUND");
    await assertDirectory(stagingDirectory, "ATTACHMENT_STAGING_DIRECTORY_INVALID");

    const expectedStagingParent = path.resolve(stagingRoot);
    if (
        path.dirname(stagingDirectory) !== expectedStagingParent ||
        !isUuid(path.basename(stagingDirectory))
    ) {
        throw fail("ATTACHMENT_STAGING_DIRECTORY_INVALID");
    }

    if (
        options.attachmentsDirectory !== undefined &&
        path.resolve(options.attachmentsDirectory) !== attachmentsDirectory
    ) {
        throw fail("ATTACHMENT_STORAGE_PATH_MISMATCH");
    }

    const chatDirectory = path.join(attachmentsDirectory, chatId);
    const chatDirectoryInfo = await lstatOrNull(chatDirectory);
    if (chatDirectoryInfo && (!chatDirectoryInfo.isDirectory() || chatDirectoryInfo.isSymbolicLink())) {
        throw fail("ATTACHMENT_CHAT_DIRECTORY_INVALID");
    }

    const seenIds = new Set();
    const attachmentManifest = [];

    for (const file of files) {
        if (
            !file ||
            typeof file !== "object" ||
            !isUuid(file.id) ||
            seenIds.has(file.id) ||
            typeof file.extension !== "string" ||
            !EXTENSION_PATTERN.test(file.extension.toLowerCase()) ||
            !Number.isSafeInteger(file.size) ||
            file.size <= 0 ||
            typeof file.tempPath !== "string"
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_ATTACHMENT");
        }

        const id = file.id.toLowerCase();
        const extension = file.extension.toLowerCase();
        if (
            storageProvider === "neon-s3-user-file" &&
            (typeof file.mimeType !== "string" ||
             !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i.test(file.mimeType))
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_ATTACHMENT_MIME_TYPE");
        }
        const sourcePath = path.resolve(file.tempPath);
        const expectedSource = path.join(stagingDirectory, id + ".upload");

        if (sourcePath !== expectedSource) {
            throw fail("ATTACHMENT_STAGING_PATH_MISMATCH");
        }

        const sourceInfo = await assertRegularFile(
            sourcePath,
            "ATTACHMENT_STAGING_FILE_INVALID"
        );
        if (sourceInfo.size !== file.size) {
            throw fail("ATTACHMENT_STAGING_SIZE_MISMATCH");
        }

        const sourceContent = await fs.readFile(sourcePath);
        const destinationPath = path.join(
            chatDirectory,
            id + "." + extension
        );
        const destinationInfo = await lstatOrNull(destinationPath);
        if (destinationInfo) {
            throw fail("ATTACHMENT_DESTINATION_ALREADY_EXISTS");
        }

        seenIds.add(id);
        attachmentManifest.push({
            id,
            extension,
            size: sourceContent.length,
            sha256: sha256(sourceContent),
            sourceRelative: path.relative(attachmentsDirectory, sourcePath),
            destinationRelative: path.relative(attachmentsDirectory, destinationPath),
            ...(storageProvider === "neon-s3-user-file" ? { mimeType: file.mimeType } : {})
        });
    }

    const transactionParent = path.join(userDirectory, ".zenix-transactions");
    await fs.mkdir(transactionParent, { recursive: true, mode: 0o700 });
    await assertDirectory(transactionParent, "CHAT_TRANSACTION_PARENT_INVALID");

    const transactionRoot = getTransactionRoot(userDirectory);
    await fs.mkdir(transactionRoot, { recursive: false, mode: 0o700 }).catch(error => {
        if (error.code !== "EEXIST") throw error;
    });
    await assertDirectory(transactionRoot, "CHAT_TRANSACTION_ROOT_INVALID");

    const transactionDirectory = path.join(transactionRoot, transactionId);
    await fs.mkdir(transactionDirectory, { recursive: false, mode: 0o700 });

    const snapshotsDirectory = path.join(transactionDirectory, "snapshots");
    try {
        await fs.mkdir(snapshotsDirectory, { recursive: false, mode: 0o700 });

        const targets = getTargetPaths(userDirectory, chatId);
        const snapshots = {};

        for (const key of Object.keys(SNAPSHOT_FILES)) {
            snapshots[key] = await snapshotFile(
                targets[key],
                path.join(snapshotsDirectory, SNAPSHOT_FILES[key])
            );
        }

        const now = new Date().toISOString();
        const journal = {
            schemaVersion: JOURNAL_SCHEMA_VERSION,
            transactionId,
            chatId: chatId.toLowerCase(),
            createdAt: now,
            updatedAt: now,
            state: "PREPARED",
            quotaReservationId,
            storageProvider,
            userId: storageUserId,
            attachmentsDirectoryRelative: "attachments",
            stagingDirectoryRelative: path.relative(attachmentsDirectory, stagingDirectory),
            chatDirectoryExistedBefore: Boolean(chatDirectoryInfo),
            snapshots,
            attachments: attachmentManifest
        };

        const journalPath = path.join(transactionDirectory, "journal.json");
        await atomicWriteFile(
            journalPath,
            Buffer.from(JSON.stringify(journal, null, 4), "utf8")
        );

        return { journalPath, journal };

    } catch (error) {
        await fs.rm(transactionDirectory, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
}

function validateJournalShape(journal, transactionId) {
    if (
        !journal ||
        typeof journal !== "object" ||
        journal.schemaVersion !== JOURNAL_SCHEMA_VERSION ||
        journal.transactionId !== transactionId ||
        !isUuid(journal.transactionId) ||
        !isUuid(journal.chatId) ||
        !STATES.includes(journal.state) ||
        typeof journal.createdAt !== "string" ||
        !Number.isFinite(Date.parse(journal.createdAt)) ||
        typeof journal.updatedAt !== "string" ||
        !Number.isFinite(Date.parse(journal.updatedAt)) ||
        !(journal.quotaReservationId === null || isUuid(journal.quotaReservationId)) ||
        journal.attachmentsDirectoryRelative !== "attachments" ||
        typeof journal.stagingDirectoryRelative !== "string" ||
        typeof journal.chatDirectoryExistedBefore !== "boolean" ||
        !journal.snapshots ||
        typeof journal.snapshots !== "object" ||
        !Array.isArray(journal.attachments)
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_JOURNAL");
    }

    const hasS3Storage = journal.storageProvider === "neon-s3-user-file";
    if (
        (journal.storageProvider !== undefined && journal.storageProvider !== null && !hasS3Storage) ||
        (hasS3Storage && !/^USER_[0-9]{3,}$/.test(journal.userId || "")) ||
        (!hasS3Storage && journal.userId !== undefined && journal.userId !== null)
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_STORAGE_METADATA");
    }

    for (const [key, filename] of Object.entries(SNAPSHOT_FILES)) {
        const snapshot = journal.snapshots[key];
        if (
            !snapshot ||
            typeof snapshot !== "object" ||
            typeof snapshot.exists !== "boolean"
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_SNAPSHOT");
        }
        if (snapshot.exists) {
            if (
                snapshot.file !== filename ||
                !Number.isSafeInteger(snapshot.size) ||
                snapshot.size < 0 ||
                typeof snapshot.sha256 !== "string" ||
                !SHA256_PATTERN.test(snapshot.sha256)
            ) {
                throw fail("INVALID_CHAT_TRANSACTION_SNAPSHOT");
            }
        } else if (snapshot.file !== null || snapshot.size !== 0 || snapshot.sha256 !== null) {
            throw fail("INVALID_CHAT_TRANSACTION_SNAPSHOT");
        }
    }

    const seenIds = new Set();
    for (const attachment of journal.attachments) {
        if (
            !attachment ||
            typeof attachment !== "object" ||
            !isUuid(attachment.id) ||
            seenIds.has(attachment.id) ||
            typeof attachment.extension !== "string" ||
            !EXTENSION_PATTERN.test(attachment.extension) ||
            !Number.isSafeInteger(attachment.size) ||
            attachment.size <= 0 ||
            typeof attachment.sha256 !== "string" ||
            !SHA256_PATTERN.test(attachment.sha256)
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_ATTACHMENT_MANIFEST");
        }
        if (
            hasS3Storage &&
            (typeof attachment.mimeType !== "string" ||
             !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i.test(attachment.mimeType))
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_ATTACHMENT_MIME_TYPE");
        }
        seenIds.add(attachment.id);
        const expectedSource = path.join(
            ".staging",
            path.basename(journal.stagingDirectoryRelative),
            attachment.id + ".upload"
        );
        const expectedDestination = path.join(
            journal.chatId,
            attachment.id + "." + attachment.extension
        );
        if (
            attachment.sourceRelative !== expectedSource ||
            attachment.destinationRelative !== expectedDestination
        ) {
            throw fail("INVALID_CHAT_TRANSACTION_ATTACHMENT_PATH");
        }
    }

    const stagingParts = journal.stagingDirectoryRelative.split(/[\\/]/);
    if (
        stagingParts.length !== 2 ||
        stagingParts[0] !== ".staging" ||
        !isUuid(stagingParts[1])
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_STAGING_PATH");
    }
}

async function readChatTransaction(userDirectoryValue, journalPathValue) {
    if (typeof userDirectoryValue !== "string" || !userDirectoryValue.trim()) {
        throw fail("INVALID_CHAT_TRANSACTION_USER_DIRECTORY");
    }
    const userDirectory = path.resolve(userDirectoryValue);
    const transactionRoot = getTransactionRoot(userDirectory);
    const journalPath = path.resolve(journalPathValue);
    const transactionDirectory = path.dirname(journalPath);
    const transactionId = path.basename(transactionDirectory);

    if (
        !isUuid(transactionId) ||
        !isInside(transactionRoot, transactionDirectory) ||
        path.dirname(transactionDirectory) !== transactionRoot ||
        path.basename(journalPath) !== "journal.json"
    ) {
        throw fail("INVALID_CHAT_TRANSACTION_JOURNAL_PATH");
    }

    await assertDirectory(userDirectory, "USER_STORAGE_NOT_INITIALIZED");
    await assertDirectory(transactionDirectory, "CHAT_TRANSACTION_DIRECTORY_INVALID");
    await assertRegularFile(journalPath, "CHAT_TRANSACTION_JOURNAL_NOT_FOUND");

    let journal;
    try {
        journal = JSON.parse(await fs.readFile(journalPath, "utf8"));
    } catch {
        throw fail("CHAT_TRANSACTION_JOURNAL_READ_FAILED");
    }

    validateJournalShape(journal, transactionId);
    return journal;
}

async function writeJournal(userDirectory, journalPath, journal) {
    journal.updatedAt = new Date().toISOString();
    await atomicWriteFile(
        journalPath,
        Buffer.from(JSON.stringify(journal, null, 4), "utf8")
    );
    return journal;
}

async function transitionChatTransaction(userDirectory, journalPath, nextState) {
    if (!STATES.includes(nextState)) {
        throw fail("INVALID_CHAT_TRANSACTION_STATE");
    }

    const journal = await readChatTransaction(userDirectory, journalPath);
    if (!NEXT_STATES[journal.state].has(nextState)) {
        throw fail("INVALID_CHAT_TRANSACTION_TRANSITION");
    }

    journal.state = nextState;
    await writeJournal(path.resolve(userDirectory), journalPath, journal);
    return journal;
}

async function markChatFilesSaved(userDirectory, journalPath) {
    return transitionChatTransaction(userDirectory, journalPath, "FILES_SAVED");
}

async function markChatStateSaved(userDirectory, journalPath) {
    return transitionChatTransaction(userDirectory, journalPath, "CHAT_SAVED");
}

async function markQuotaCommitted(userDirectory, journalPath) {
    return transitionChatTransaction(userDirectory, journalPath, "QUOTA_COMMITTED");
}

async function markChatTransactionCommitted(userDirectory, journalPath) {
    return transitionChatTransaction(userDirectory, journalPath, "COMMITTED");
}

async function restoreSnapshot(userDirectory, transactionDirectory, targetPath, snapshot) {
    const parent = path.dirname(targetPath);
    await assertDirectory(parent, "CHAT_TRANSACTION_RESTORE_DIRECTORY_INVALID");

    const current = await lstatOrNull(targetPath);
    if (current && (!current.isFile() || current.isSymbolicLink())) {
        throw fail("CHAT_TRANSACTION_RESTORE_TARGET_INVALID");
    }

    if (!snapshot.exists) {
        if (current) await fs.unlink(targetPath);
        return;
    }

    const snapshotPath = path.join(
        transactionDirectory,
        "snapshots",
        snapshot.file
    );
    await assertDirectory(path.dirname(snapshotPath), "CHAT_TRANSACTION_SNAPSHOT_DIRECTORY_INVALID");
    await assertRegularFile(snapshotPath, "CHAT_TRANSACTION_SNAPSHOT_MISSING");

    const content = await fs.readFile(snapshotPath);
    if (content.length !== snapshot.size || sha256(content) !== snapshot.sha256) {
        throw fail("CHAT_TRANSACTION_SNAPSHOT_INTEGRITY_FAILED");
    }

    await atomicWriteFile(targetPath, content);
}

async function cleanupStagingDirectory(userDirectory, journal) {
    const attachmentsDirectory = path.join(userDirectory, "attachments");

    await assertDirectory(
        attachmentsDirectory,
        "CHAT_TRANSACTION_ATTACHMENT_DIRECTORY_INVALID"
    );

    const stagingRoot = path.join(attachmentsDirectory, ".staging");

    await assertDirectory(
        stagingRoot,
        "CHAT_TRANSACTION_STAGING_ROOT_INVALID"
    );

    const stagingDirectory = normalizeRelativePath(
        journal.stagingDirectoryRelative,
        attachmentsDirectory,
        "INVALID_CHAT_TRANSACTION_STAGING_PATH"
    );

    if (path.dirname(stagingDirectory) !== stagingRoot) {
        throw fail("INVALID_CHAT_TRANSACTION_STAGING_PATH");
    }

    const info = await lstatOrNull(stagingDirectory);
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) {
        throw fail("CHAT_TRANSACTION_STAGING_DIRECTORY_INVALID");
    }

    await fs.rm(stagingDirectory, { recursive: true, force: true });
}

async function removeCreatedAttachments(userDirectory, journal) {
    const attachmentsDirectory = path.join(userDirectory, "attachments");

    await assertDirectory(
        attachmentsDirectory,
        "CHAT_TRANSACTION_ATTACHMENT_DIRECTORY_INVALID"
    );

    const chatDirectory = path.join(attachmentsDirectory, journal.chatId);
    const chatDirectoryInfo = await lstatOrNull(chatDirectory);

    if (
        chatDirectoryInfo &&
        (!chatDirectoryInfo.isDirectory() || chatDirectoryInfo.isSymbolicLink())
    ) {
        throw fail("CHAT_TRANSACTION_ATTACHMENT_DIRECTORY_INVALID");
    }

    for (const attachment of [...journal.attachments].reverse()) {
        const destinationPath = normalizeRelativePath(
            attachment.destinationRelative,
            attachmentsDirectory,
            "INVALID_CHAT_TRANSACTION_ATTACHMENT_PATH"
        );
        const info = await lstatOrNull(destinationPath);
        if (!info) continue;
        if (!info.isFile() || info.isSymbolicLink()) {
            throw fail("CHAT_TRANSACTION_ATTACHMENT_TARGET_INVALID");
        }

        const content = await fs.readFile(destinationPath);
        const actualHash = sha256(content);
        if (content.length > attachment.size) {
            throw fail("CHAT_TRANSACTION_ATTACHMENT_INTEGRITY_FAILED");
        }
        if (content.length === attachment.size && actualHash !== attachment.sha256) {
            throw fail("CHAT_TRANSACTION_ATTACHMENT_INTEGRITY_FAILED");
        }
        // A smaller file can be an interrupted copyFile() result. The destination
        // was verified absent before PREPARED, and the caller must hold chats-list lock.
        await fs.unlink(destinationPath);
    }

    if (!journal.chatDirectoryExistedBefore) {
        const directoryInfo = await lstatOrNull(chatDirectory);
        if (directoryInfo) {
            if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
                throw fail("CHAT_TRANSACTION_ATTACHMENT_DIRECTORY_INVALID");
            }
            try {
                await fs.rmdir(chatDirectory);
            } catch (error) {
                if (!(["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code))) {
                    throw error;
                }
            }
        }
    }
}

async function rollbackChatTransaction(options) {
    if (!options || typeof options !== "object") {
        throw fail("INVALID_CHAT_TRANSACTION_ROLLBACK_OPTIONS");
    }

    const userDirectory = path.resolve(options.userDirectory || "");
    const journalPath = path.resolve(options.journalPath || "");
    const transactionDirectory = path.dirname(journalPath);
    const journal = await readChatTransaction(userDirectory, journalPath);

    if (journal.state === "COMMITTED") {
        return { rolledBack: false, reason: "ALREADY_COMMITTED", journal };
    }
    if (journal.state === "ROLLED_BACK") {
        return { rolledBack: false, reason: "ALREADY_ROLLED_BACK", journal };
    }

    if (journal.state !== "ROLLING_BACK") {
        journal.state = "ROLLING_BACK";
        await writeJournal(userDirectory, journalPath, journal);
    }

    const targets = getTargetPaths(userDirectory, journal.chatId);

    // Restore references first. Any unreferenced new files are removed afterwards.
    for (const key of ["chatHistory", "chats", "history"]) {
        await restoreSnapshot(
            userDirectory,
            transactionDirectory,
            targets[key],
            journal.snapshots[key]
        );
    }

    if (journal.storageProvider === "neon-s3-user-file") {
        const objectStorage = options.objectStorage;
        if (!objectStorage || typeof objectStorage.deleteFile !== "function") {
            throw fail("CHAT_TRANSACTION_OBJECT_STORAGE_REQUIRED");
        }
        for (const attachment of [...journal.attachments].reverse()) {
            await objectStorage.deleteFile({
                userId: journal.userId,
                chatId: journal.chatId,
                attachmentId: attachment.id,
                extension: attachment.extension,
                mimeType: attachment.mimeType
            });
        }
    }
    await removeCreatedAttachments(userDirectory, journal);
    await cleanupStagingDirectory(userDirectory, journal);

    if (journal.quotaReservationId) {
        if (typeof options.quotaRollback !== "function") {
            throw fail("CHAT_TRANSACTION_QUOTA_RECOVERY_HANDLER_REQUIRED");
        }
        await options.quotaRollback(journal.quotaReservationId);
    }

    journal.state = "ROLLED_BACK";
    await writeJournal(userDirectory, journalPath, journal);

    return { rolledBack: true, journal };
}

async function finalizeChatTransaction(userDirectoryValue, journalPathValue) {
    const userDirectory = path.resolve(userDirectoryValue);
    const journalPath = path.resolve(journalPathValue);
    const journal = await readChatTransaction(userDirectory, journalPath);

    if (journal.state !== "COMMITTED" && journal.state !== "ROLLED_BACK") {
        throw fail("CHAT_TRANSACTION_NOT_FINAL");
    }

    if (journal.state === "COMMITTED") {
        await cleanupStagingDirectory(userDirectory, journal);
    }

    const transactionDirectory = path.dirname(journalPath);
    const transactionRoot = getTransactionRoot(userDirectory);
    if (path.dirname(transactionDirectory) !== transactionRoot) {
        throw fail("INVALID_CHAT_TRANSACTION_DIRECTORY");
    }
    await fs.rm(transactionDirectory, { recursive: true, force: true });
    return true;
}

async function recoverChatTransactions(options) {
    if (!options || typeof options !== "object" || typeof options.userDirectory !== "string") {
        throw fail("INVALID_CHAT_TRANSACTION_RECOVERY_OPTIONS");
    }

    const userDirectory = path.resolve(options.userDirectory);
    await assertDirectory(userDirectory, "USER_STORAGE_NOT_INITIALIZED");

    const transactionParent = path.join(userDirectory, ".zenix-transactions");
    const parentInfo = await lstatOrNull(transactionParent);
    if (!parentInfo) {
        return { rolledBack: [], finalized: [], skipped: [], errors: [] };
    }
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) {
        throw fail("CHAT_TRANSACTION_PARENT_INVALID");
    }

    const transactionRoot = getTransactionRoot(userDirectory);
    const rootInfo = await lstatOrNull(transactionRoot);
    if (!rootInfo) {
        return { rolledBack: [], finalized: [], skipped: [], errors: [] };
    }
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
        throw fail("CHAT_TRANSACTION_ROOT_INVALID");
    }

    const report = { rolledBack: [], finalized: [], skipped: [], errors: [] };
    const entries = await fs.readdir(transactionRoot, { withFileTypes: true });

    for (const entry of entries) {
        if (!entry.isDirectory() || !UUID_PATTERN.test(entry.name)) {
            report.skipped.push({ name: entry.name, reason: "UNRECOGNIZED_ENTRY" });
            continue;
        }

        const journalPath = path.join(transactionRoot, entry.name, "journal.json");
        const journalInfo = await lstatOrNull(journalPath);
        if (!journalInfo) {
            // A crash while writing snapshots happens before PREPARED and before
            // any user data is changed. Keep this orphan for explicit inspection.
            report.skipped.push({ transactionId: entry.name, reason: "JOURNAL_NOT_CREATED" });
            continue;
        }

        try {
            const journal = await readChatTransaction(userDirectory, journalPath);
            if (journal.state === "COMMITTED" || journal.state === "ROLLED_BACK") {
                await finalizeChatTransaction(userDirectory, journalPath);
                report.finalized.push({ transactionId: entry.name, state: journal.state });
                continue;
            }

            const rollbackResult = await rollbackChatTransaction({
                userDirectory,
                journalPath,
                objectStorage: options.objectStorage,
                quotaRollback: options.quotaRollback
            });
            if (rollbackResult.rolledBack) {
                report.rolledBack.push({ transactionId: entry.name });
            }
            await finalizeChatTransaction(userDirectory, journalPath);

        } catch (error) {
            report.errors.push({
                transactionId: entry.name,
                code: error.code || error.message || "RECOVERY_FAILED"
            });
        }
    }

    return report;
}

module.exports = {
    prepareChatTransaction,
    readChatTransaction,
    markChatFilesSaved,
    markChatStateSaved,
    markQuotaCommitted,
    markChatTransactionCommitted,
    rollbackChatTransaction,
    finalizeChatTransaction,
    recoverChatTransactions
};
