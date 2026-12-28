"use strict";

const defaultFs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HASH_PATTERN = /^[a-f0-9]{64}$/;

const JOURNAL_ROOT = path.join(
    ".zenix-transactions",
    "chat-state"
);

const SNAPSHOT_FILES = Object.freeze({
    chatHistory: "chat-history.snapshot",
    chats: "chats.snapshot",
    history: "history.snapshot"
});

const ORDER = Object.freeze([
    "chatHistory",
    "chats",
    "history"
]);

const VALID_STATES = new Set([
    "PREPARED",
    "ROLLING_BACK",
    "ROLLED_BACK",
    "COMMITTED"
]);

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function getFs(options) {
    const io = options?.fs || defaultFs;

    const required = [
        "lstatSync",
        "existsSync",
        "mkdirSync",
        "readdirSync",
        "readFileSync",
        "writeFileSync",
        "openSync",
        "closeSync",
        "fsyncSync",
        "renameSync",
        "unlinkSync",
        "rmSync"
    ];

    for (const name of required) {
        if (typeof io[name] !== "function") {
            throw fail("CHAT_STATE_FS_METHOD_MISSING");
        }
    }

    return io;
}

function isInside(root, target) {
    const relative = path.relative(root, target);

    return relative === "" || (
        relative !== ".." &&
        !relative.startsWith(".." + path.sep) &&
        !path.isAbsolute(relative)
    );
}

function lstatOrNull(io, filePath) {
    try {
        return io.lstatSync(filePath);
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

function assertDirectory(io, directory, code) {
    const info = lstatOrNull(io, directory);

    if (
        !info ||
        !info.isDirectory() ||
        info.isSymbolicLink()
    ) {
        throw fail(code);
    }
}

function assertRegularFile(io, filePath, code) {
    const info = lstatOrNull(io, filePath);

    if (
        !info ||
        !info.isFile() ||
        info.isSymbolicLink()
    ) {
        throw fail(code);
    }

    return info;
}

function ensureDirectory(io, directory, code) {
    io.mkdirSync(directory, {
        recursive: true,
        mode: 0o700
    });

    assertDirectory(io, directory, code);
}

function sha256(content) {
    return crypto
        .createHash("sha256")
        .update(content)
        .digest("hex");
}

function durableCreateFile(io, filePath, content) {
    let descriptor = null;

    try {
        descriptor = io.openSync(filePath, "wx", 0o600);
        io.writeFileSync(descriptor, content);
        io.fsyncSync(descriptor);

    } finally {
        if (descriptor !== null) {
            io.closeSync(descriptor);
        }
    }
}

function atomicWrite(io, targetPath, content) {
    assertDirectory(
        io,
        path.dirname(targetPath),
        "CHAT_STATE_TARGET_DIRECTORY_INVALID"
    );

    const existing = lstatOrNull(io, targetPath);

    if (existing && (
        !existing.isFile() ||
        existing.isSymbolicLink()
    )) {
        throw fail("CHAT_STATE_TARGET_FILE_INVALID");
    }

    const temporaryPath =
        targetPath +
        ".zenix-state-" +
        process.pid +
        "-" +
        crypto.randomUUID() +
        ".tmp";

    try {
        durableCreateFile(io, temporaryPath, content);

        const current = lstatOrNull(io, targetPath);

        if (current && (
            !current.isFile() ||
            current.isSymbolicLink()
        )) {
            throw fail("CHAT_STATE_TARGET_CHANGED");
        }

        io.renameSync(temporaryPath, targetPath);

    } finally {
        if (io.existsSync(temporaryPath)) {
            io.unlinkSync(temporaryPath);
        }
    }
}

function getTargets(userDirectory, chatId) {
    const chatsDirectory = path.join(userDirectory, "chats");

    const targets = {
        chatHistory: path.join(
            chatsDirectory,
            chatId + ".json"
        ),
        chats: path.join(userDirectory, "chats.json"),
        history: path.join(userDirectory, "history.json")
    };

    for (const target of Object.values(targets)) {
        if (!isInside(userDirectory, target)) {
            throw fail("CHAT_STATE_TARGET_PATH_INVALID");
        }
    }

    return targets;
}

function writeJournal(io, journalPath, journal) {
    journal.updatedAt = new Date().toISOString();

    atomicWrite(
        io,
        journalPath,
        Buffer.from(JSON.stringify(journal, null, 4), "utf8")
    );
}

function snapshotFile(io, sourcePath, snapshotPath) {
    const info = lstatOrNull(io, sourcePath);

    if (!info) {
        return {
            exists: false,
            file: null,
            size: 0,
            sha256: null
        };
    }

    if (!info.isFile() || info.isSymbolicLink()) {
        throw fail("CHAT_STATE_SNAPSHOT_SOURCE_INVALID");
    }

    const content = io.readFileSync(sourcePath);

    durableCreateFile(io, snapshotPath, content);

    return {
        exists: true,
        file: path.basename(snapshotPath),
        size: content.length,
        sha256: sha256(content)
    };
}

function prepareChatStateTransaction(options) {
    const io = getFs(options);

    const userDirectory = path.resolve(options.userDirectory || "");
    const chatId = options.chatId;

    if (!isUuid(chatId) || !userDirectory) {
        throw fail("INVALID_CHAT_STATE_TRANSACTION_IDENTITY");
    }

    assertDirectory(
        io,
        userDirectory,
        "USER_STORAGE_NOT_INITIALIZED"
    );

    const targets = getTargets(userDirectory, chatId);

    assertDirectory(
        io,
        path.join(userDirectory, "chats"),
        "CHAT_STORAGE_NOT_INITIALIZED"
    );

    const transactionParent = path.join(
        userDirectory,
        ".zenix-transactions"
    );

    const transactionRoot = path.join(
        userDirectory,
        JOURNAL_ROOT
    );

    ensureDirectory(
        io,
        transactionParent,
        "CHAT_STATE_TRANSACTION_PARENT_INVALID"
    );

    ensureDirectory(
        io,
        transactionRoot,
        "CHAT_STATE_TRANSACTION_ROOT_INVALID"
    );

    const transactionId = crypto.randomUUID();

    const transactionDirectory = path.join(
        transactionRoot,
        transactionId
    );

    io.mkdirSync(transactionDirectory, {
        recursive: false,
        mode: 0o700
    });

    const snapshotsDirectory = path.join(
        transactionDirectory,
        "snapshots"
    );

    try {
        io.mkdirSync(snapshotsDirectory, {
            recursive: false,
            mode: 0o700
        });

        const snapshots = {};

        for (const key of ORDER) {
            snapshots[key] = snapshotFile(
                io,
                targets[key],
                path.join(
                    snapshotsDirectory,
                    SNAPSHOT_FILES[key]
                )
            );
        }

        const now = new Date().toISOString();

        const journal = {
            schemaVersion: 1,
            transactionId,
            chatId: chatId.toLowerCase(),
            state: "PREPARED",
            createdAt: now,
            updatedAt: now,
            snapshots
        };

        const journalPath = path.join(
            transactionDirectory,
            "journal.json"
        );

        writeJournal(io, journalPath, journal);

        return {
            journalPath,
            transactionDirectory,
            transactionId
        };

    } catch (error) {
        io.rmSync(transactionDirectory, {
            recursive: true,
            force: true
        });

        throw error;
    }
}

function isUuid(value) {
    return typeof value === "string" &&
        UUID_PATTERN.test(value);
}

function validateJournal(journal, transactionId) {
    if (
        !journal ||
        journal.schemaVersion !== 1 ||
        journal.transactionId !== transactionId ||
        !isUuid(journal.transactionId) ||
        !isUuid(journal.chatId) ||
        !VALID_STATES.has(journal.state) ||
        typeof journal.createdAt !== "string" ||
        !Number.isFinite(Date.parse(journal.createdAt)) ||
        !journal.snapshots ||
        typeof journal.snapshots !== "object"
    ) {
        throw fail("INVALID_CHAT_STATE_JOURNAL");
    }

    for (const [key, filename] of Object.entries(SNAPSHOT_FILES)) {
        const snapshot = journal.snapshots[key];

        if (
            !snapshot ||
            typeof snapshot.exists !== "boolean"
        ) {
            throw fail("INVALID_CHAT_STATE_SNAPSHOT");
        }

        if (snapshot.exists) {
            if (
                snapshot.file !== filename ||
                !Number.isSafeInteger(snapshot.size) ||
                snapshot.size < 0 ||
                typeof snapshot.sha256 !== "string" ||
                !HASH_PATTERN.test(snapshot.sha256)
            ) {
                throw fail("INVALID_CHAT_STATE_SNAPSHOT");
            }
        } else if (
            snapshot.file !== null ||
            snapshot.size !== 0 ||
            snapshot.sha256 !== null
        ) {
            throw fail("INVALID_CHAT_STATE_SNAPSHOT");
        }
    }

    return journal;
}

function getJournal(io, userDirectory, journalPath) {
    const transactionDirectory = path.dirname(journalPath);
    const transactionId = path.basename(transactionDirectory);

    const transactionRoot = path.join(
        userDirectory,
        JOURNAL_ROOT
    );

    if (
        !isUuid(transactionId) ||
        path.dirname(transactionDirectory) !== transactionRoot
    ) {
        throw fail("CHAT_STATE_TRANSACTION_PATH_INVALID");
    }

    assertDirectory(
        io,
        transactionDirectory,
        "CHAT_STATE_TRANSACTION_DIRECTORY_INVALID"
    );

    assertRegularFile(
        io,
        journalPath,
        "CHAT_STATE_JOURNAL_MISSING"
    );

    let journal;

    try {
        journal = JSON.parse(
            io.readFileSync(journalPath, "utf8")
        );
    } catch {
        throw fail("CHAT_STATE_JOURNAL_CORRUPTED");
    }

    return validateJournal(journal, transactionId);
}

function restoreSnapshot(
    io,
    userDirectory,
    transactionDirectory,
    targetPath,
    snapshot
) {
    assertDirectory(
        io,
        path.dirname(targetPath),
        "CHAT_STATE_RESTORE_DIRECTORY_INVALID"
    );

    const current = lstatOrNull(io, targetPath);

    if (current && (
        !current.isFile() ||
        current.isSymbolicLink()
    )) {
        throw fail("CHAT_STATE_RESTORE_TARGET_INVALID");
    }

    if (!snapshot.exists) {
        if (current) io.unlinkSync(targetPath);
        return;
    }

    const snapshotPath = path.join(
        transactionDirectory,
        "snapshots",
        snapshot.file
    );

    assertDirectory(
        io,
        path.dirname(snapshotPath),
        "CHAT_STATE_SNAPSHOT_DIRECTORY_INVALID"
    );

    assertRegularFile(
        io,
        snapshotPath,
        "CHAT_STATE_SNAPSHOT_MISSING"
    );

    const content = io.readFileSync(snapshotPath);

    if (
        content.length !== snapshot.size ||
        sha256(content) !== snapshot.sha256
    ) {
        throw fail("CHAT_STATE_SNAPSHOT_INTEGRITY_FAILED");
    }

    atomicWrite(io, targetPath, content);
}

function cleanupTransaction(io, userDirectory, transactionDirectory) {
    const transactionRoot = path.resolve(
        userDirectory,
        JOURNAL_ROOT
    );

    const resolved = path.resolve(transactionDirectory);

    if (
        path.dirname(resolved) !== transactionRoot ||
        !isInside(transactionRoot, resolved)
    ) {
        throw fail("CHAT_STATE_CLEANUP_PATH_INVALID");
    }

    const info = lstatOrNull(io, resolved);

    if (!info) return;

    if (!info.isDirectory() || info.isSymbolicLink()) {
        throw fail("CHAT_STATE_CLEANUP_DIRECTORY_INVALID");
    }

    io.rmSync(resolved, {
        recursive: true,
        force: true
    });
}

function rollbackChatStateTransaction(options) {
    const io = getFs(options);

    const userDirectory = path.resolve(options.userDirectory || "");
    const journalPath = path.resolve(options.journalPath || "");

    const transactionDirectory = path.dirname(journalPath);
    const journal = getJournal(io, userDirectory, journalPath);

    if (
        journal.state === "COMMITTED" ||
        journal.state === "ROLLED_BACK"
    ) {
        return {
            rolledBack: false,
            reason: journal.state
        };
    }

    journal.state = "ROLLING_BACK";
    writeJournal(io, journalPath, journal);

    const targets = getTargets(userDirectory, journal.chatId);

    for (const key of ORDER) {
        restoreSnapshot(
            io,
            userDirectory,
            transactionDirectory,
            targets[key],
            journal.snapshots[key]
        );
    }

    journal.state = "ROLLED_BACK";
    writeJournal(io, journalPath, journal);

    return {
        rolledBack: true
    };
}

function saveChatStateAtomically(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !Array.isArray(options.chatHistory) ||
        !Array.isArray(options.chats) ||
        !Array.isArray(options.generalHistory)
    ) {
        throw fail("INVALID_CHAT_STATE_DATA");
    }

    const payloads = {
        chatHistory: Buffer.from(
            JSON.stringify(options.chatHistory, null, 2),
            "utf8"
        ),
        chats: Buffer.from(
            JSON.stringify(options.chats, null, 4),
            "utf8"
        ),
        history: Buffer.from(
            JSON.stringify(options.generalHistory, null, 4),
            "utf8"
        )
    };

    const io = getFs(options);

    const prepared = prepareChatStateTransaction({
        ...options,
        fs: io
    });

    let committed = false;

    try {
        const userDirectory = path.resolve(options.userDirectory);
        const targets = getTargets(userDirectory, options.chatId);

        for (const key of ORDER) {
            atomicWrite(io, targets[key], payloads[key]);
        }

        const journal = getJournal(
            io,
            userDirectory,
            prepared.journalPath
        );

        journal.state = "COMMITTED";

        writeJournal(
            io,
            prepared.journalPath,
            journal
        );

        committed = true;

        // Cleanup failure does not undo an already committed transaction.
        try {
            cleanupTransaction(
                io,
                userDirectory,
                prepared.transactionDirectory
            );
        } catch {
            // A later recovery pass will finalize the committed journal.
        }

        return true;

    } catch (error) {
        if (!committed) {
            try {
                const rollback = rollbackChatStateTransaction({
                    userDirectory: options.userDirectory,
                    journalPath: prepared.journalPath,
                    fs: io
                });

                if (rollback.rolledBack) {
                    cleanupTransaction(
                        io,
                        options.userDirectory,
                        prepared.transactionDirectory
                    );
                }

            } catch (rollbackError) {
                error.rollbackError = rollbackError;
            }
        }

        throw error;
    }
}

function recoverChatStateTransactions(options) {
    const io = getFs(options);
    const userDirectory = path.resolve(options.userDirectory || "");

    assertDirectory(
        io,
        userDirectory,
        "USER_STORAGE_NOT_INITIALIZED"
    );

    const report = {
        rolledBack: [],
        finalized: [],
        skipped: [],
        errors: []
    };

    const parent = path.join(
        userDirectory,
        ".zenix-transactions"
    );

    const parentInfo = lstatOrNull(io, parent);

    if (!parentInfo) return report;

    assertDirectory(
        io,
        parent,
        "CHAT_STATE_TRANSACTION_PARENT_INVALID"
    );

    const transactionRoot = path.join(
        userDirectory,
        JOURNAL_ROOT
    );

    const rootInfo = lstatOrNull(io, transactionRoot);

    if (!rootInfo) return report;

    assertDirectory(
        io,
        transactionRoot,
        "CHAT_STATE_TRANSACTION_ROOT_INVALID"
    );

    for (const entry of io.readdirSync(transactionRoot)) {
        if (!isUuid(entry)) {
            report.skipped.push({
                transactionId: entry,
                reason: "INVALID_TRANSACTION_DIRECTORY_NAME"
            });
            continue;
        }

        const transactionDirectory = path.join(
            transactionRoot,
            entry
        );

        try {
            assertDirectory(
                io,
                transactionDirectory,
                "CHAT_STATE_TRANSACTION_DIRECTORY_INVALID"
            );

            const journalPath = path.join(
                transactionDirectory,
                "journal.json"
            );

            const journalInfo = lstatOrNull(io, journalPath);

            // No user data is modified before PREPARED is written.
            if (!journalInfo) {
                cleanupTransaction(
                    io,
                    userDirectory,
                    transactionDirectory
                );

                report.finalized.push({
                    transactionId: entry,
                    reason: "INCOMPLETE_PREPARE_REMOVED"
                });

                continue;
            }

            const journal = getJournal(
                io,
                userDirectory,
                journalPath
            );

            if (
                journal.state === "COMMITTED" ||
                journal.state === "ROLLED_BACK"
            ) {
                cleanupTransaction(
                    io,
                    userDirectory,
                    transactionDirectory
                );

                report.finalized.push({
                    transactionId: entry,
                    state: journal.state
                });

                continue;
            }

            const rollback = rollbackChatStateTransaction({
                userDirectory,
                journalPath,
                fs: io
            });

            if (rollback.rolledBack) {
                cleanupTransaction(
                    io,
                    userDirectory,
                    transactionDirectory
                );

                report.rolledBack.push({
                    transactionId: entry
                });
            }

        } catch (error) {
            report.errors.push({
                transactionId: entry,
                code: error.code || error.message || "RECOVERY_FAILED"
            });
        }
    }

    return report;
}

module.exports = {
    prepareChatStateTransaction,
    saveChatStateAtomically,
    rollbackChatStateTransaction,
    recoverChatStateTransactions
};