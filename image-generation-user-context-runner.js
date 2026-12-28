"use strict";

const USER_ID_PATTERN = /^USER_\d{3,}$/;

function makeError(code, status = 503) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function createImageGenerationUserContextRunner(dependencies) {
    if (
        !dependencies ||
        typeof dependencies !== "object" ||
        Array.isArray(dependencies)
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_USER_CONTEXT_DEPENDENCIES_REQUIRED");
    }

    if (typeof dependencies.isOnlineEnvironment !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_USER_CONTEXT_ENVIRONMENT_REQUIRED");
    }

    const memoryStorage = dependencies.memoryStorage;

    if (!memoryStorage || typeof memoryStorage.run !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_USER_CONTEXT_STORAGE_REQUIRED");
    }

    async function runWithUserContext(userId, callback) {
        if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) {
            throw makeError("IMAGE_GLOBAL_QUEUE_INVALID_USER_ID", 403);
        }

        if (typeof callback !== "function") {
            throw makeError("IMAGE_GLOBAL_QUEUE_USER_CONTEXT_CALLBACK_REQUIRED");
        }

        let registeredUser = false;

        if (dependencies.isOnlineEnvironment()) {
            const dbPool = dependencies.dbPool;

            if (!dbPool || typeof dbPool.query !== "function") {
                throw makeError("IMAGE_GLOBAL_QUEUE_DATABASE_NOT_AVAILABLE", 503);
            }

            let result;

            try {
                result = await dbPool.query(
                    `SELECT id
                     FROM public.zenix_users
                     WHERE id = $1
                     LIMIT 1`,
                    [userId]
                );
            } catch {
                throw makeError("IMAGE_GLOBAL_QUEUE_USER_LOOKUP_FAILED", 503);
            }

            if (!Number.isSafeInteger(result?.rowCount) || result.rowCount < 0) {
                throw makeError("IMAGE_GLOBAL_QUEUE_USER_LOOKUP_INVALID", 503);
            }

            registeredUser = result.rowCount > 0;
        } else {
            if (typeof dependencies.loadUsers !== "function") {
                throw makeError("IMAGE_GLOBAL_QUEUE_USER_LOADER_REQUIRED", 503);
            }

            let users;

            try {
                users = dependencies.loadUsers();
            } catch {
                throw makeError("IMAGE_GLOBAL_QUEUE_USER_LOOKUP_FAILED", 503);
            }

            if (!Array.isArray(users)) {
                throw makeError("IMAGE_GLOBAL_QUEUE_INVALID_USERS_DATA", 503);
            }

            registeredUser = users.some(
                user => user && user.id === userId
            );
        }

        if (!registeredUser) {
            throw makeError("IMAGE_GLOBAL_QUEUE_USER_NOT_REGISTERED", 403);
        }

        return memoryStorage.run(
            { userId },
            callback
        );
    }

    return Object.freeze({
        runWithUserContext
    });
}

module.exports = {
    createImageGenerationUserContextRunner
};