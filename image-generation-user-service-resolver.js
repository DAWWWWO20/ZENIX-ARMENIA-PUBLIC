"use strict";

const USER_ID_PATTERN = /^USER_\d{3,}$/;

function makeError(code, status = 503) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function createUserImageGenerationServiceResolver(dependencies = {}) {
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) {
        throw new TypeError("INVALID_USER_IMAGE_SERVICE_RESOLVER_DEPENDENCIES");
    }

    const requiredFunctions = [
        "isOnlineEnvironment",
        "getCurrentUserId",
        "getCloudflareCredentials",
        "createService",
        "getLocalService"
    ];

    for (const name of requiredFunctions) {
        if (typeof dependencies[name] !== "function") {
            throw new TypeError("USER_IMAGE_SERVICE_RESOLVER_DEPENDENCY_MISSING_" + name.toUpperCase());
        }
    }

    function getSharedCredentials() {
        let credentials;

        try {
            credentials = dependencies.getCloudflareCredentials();
        } catch {
            throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_UNAVAILABLE", 503);
        }

        if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
            throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_REQUIRED", 503);
        }

        const accountId = typeof credentials.accountId === "string"
            ? credentials.accountId.trim()
            : "";
        const apiToken = typeof credentials.apiToken === "string"
            ? credentials.apiToken.trim()
            : "";

        if (!accountId || !apiToken) {
            throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_REQUIRED", 503);
        }

        if (
            !/^[a-f0-9]{32}$/i.test(accountId) ||
            apiToken.length < 8 ||
            apiToken.length > 4096 ||
            /[\u0000-\u001f\u007f]/.test(apiToken)
        ) {
            throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_INVALID", 503);
        }

        return { accountId, apiToken };
    }

    async function getImageGenerationService(userId) {
        if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) {
            throw makeError("INVALID_IMAGE_GENERATION_USER", 403);
        }

        if (!dependencies.isOnlineEnvironment()) {
            const localService = dependencies.getLocalService();
            if (typeof localService?.generateImage !== "function") {
                throw makeError("IMAGE_GENERATION_SERVICE_UNAVAILABLE", 503);
            }
            return localService;
        }

        if (dependencies.getCurrentUserId() !== userId) {
            throw makeError("IMAGE_GENERATION_USER_CONTEXT_MISMATCH", 403);
        }

        const credentials = getSharedCredentials();

        const service = dependencies.createService({
            accountId: credentials.accountId,
            apiToken: credentials.apiToken,
            cloudflareOnly: true
        });

        if (typeof service?.generateImage !== "function") {
            throw makeError("IMAGE_GENERATION_SERVICE_UNAVAILABLE", 503);
        }

        return service;
    }

    return Object.freeze({ getImageGenerationService });
}

module.exports = { createUserImageGenerationServiceResolver };