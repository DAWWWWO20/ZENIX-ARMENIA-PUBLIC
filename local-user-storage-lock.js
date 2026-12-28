"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const lockfile = require("proper-lockfile");

const USER_ID_PATTERN = /^USER_\d{3,}$/;

const CHAT_ID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeLockKey(key) {
    if (
        key === "memory" ||
        key === "history" ||
        key === "chats-list" ||
        key === "usage-init"
    ) {
        return key;
    }

    if (typeof key === "string" && key.startsWith("chat:")) {
        const chatId = key.slice(5);

        if (CHAT_ID_PATTERN.test(chatId)) {
            return "chat:" + chatId.toLowerCase();
        }
    }

    throw new Error("INVALID_STORAGE_LOCK_KEY");
}

function getLockTargetName(key) {
    if (key.startsWith("chat:")) {
        return "chat-" + key.slice(5) + ".target";
    }

    return key + ".target";
}

async function ensureLockTarget(targetPath) {
    const directory = path.dirname(targetPath);

    await fs.mkdir(directory, {
        recursive: true
    });

    const directoryInfo = await fs.lstat(directory);

    if (
        !directoryInfo.isDirectory() ||
        directoryInfo.isSymbolicLink()
    ) {
        throw new Error("INVALID_LOCK_DIRECTORY");
    }

    let handle = null;

    try {
        handle = await fs.open(targetPath, "wx", 0o600);

    } catch (error) {
        if (error.code !== "EEXIST") {
            throw error;
        }

        const targetInfo = await fs.lstat(targetPath);

        if (
            !targetInfo.isFile() ||
            targetInfo.isSymbolicLink()
        ) {
            throw new Error("INVALID_LOCK_TARGET");
        }

    } finally {
        if (handle) {
            await handle.close();
        }
    }
}

async function withLocalUserStorageLocks(
    options,
    callback
) {
    if (
        !options ||
        typeof options !== "object" ||
        typeof options.usersDirectory !== "string" ||
        typeof options.userId !== "string" ||
        !USER_ID_PATTERN.test(options.userId) ||
        !Array.isArray(options.keys) ||
        options.keys.length === 0 ||
        typeof callback !== "function"
    ) {
        throw new Error("INVALID_STORAGE_LOCK_OPTIONS");
    }

    const usersRoot = path.resolve(options.usersDirectory);

    const userDirectory = path.resolve(
        usersRoot,
        options.userId
    );

    if (path.dirname(userDirectory) !== usersRoot) {
        throw new Error("INVALID_USER_STORAGE_PATH");
    }

    const userInfo = await fs.lstat(userDirectory);

    if (
        !userInfo.isDirectory() ||
        userInfo.isSymbolicLink()
    ) {
        throw new Error("USER_STORAGE_NOT_INITIALIZED");
    }

    const lockKeys = [
        ...new Set(options.keys.map(normalizeLockKey))
    ].sort();

    const lockDirectory = path.join(
        userDirectory,
        ".zenix-locks"
    );

    await fs.mkdir(lockDirectory, {
        recursive: true
    });

    const releases = [];

    let result;
    let operationError;
    let hasOperationError = false;

    try {
        for (const key of lockKeys) {
            const targetPath = path.join(
                lockDirectory,
                getLockTargetName(key)
            );

            await ensureLockTarget(targetPath);

            const release = await lockfile.lock(
                targetPath,
                {
                    realpath: false,
                    stale: 30000,
                    update: 10000,
                    retries: {
                        retries: 120,
                        minTimeout: 100,
                        maxTimeout: 250,
                        randomize: true
                    }
                }
            );

            releases.push(release);
        }

        result = await callback();

    } catch (error) {
        operationError = error;
        hasOperationError = true;
    }

    let releaseError = null;

    for (const release of releases.reverse()) {
        try {
            await release();
        } catch (error) {
            if (!releaseError) {
                releaseError = error;
            }
        }
    }

    if (hasOperationError) {
        if (
            releaseError &&
            operationError !== null &&
            (
                typeof operationError === "object" ||
                typeof operationError === "function"
            )
        ) {
            operationError.unlockError = releaseError;
        }

        throw operationError;
    }

    if (releaseError) {
        throw releaseError;
    }

    return result;
}

async function withLocalUserStorageLock(
    options,
    callback
) {
    if (!options || typeof options.key !== "string") {
        throw new Error("INVALID_STORAGE_LOCK_KEY");
    }

    return withLocalUserStorageLocks(
        {
            ...options,
            keys: [options.key]
        },
        callback
    );
}

module.exports = {
    withLocalUserStorageLock,
    withLocalUserStorageLocks
};