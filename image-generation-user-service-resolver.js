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
        "getCredentialStore",
        "createService",
        "getLocalService"
    ];

    for (const name of requiredFunctions) {
        if (typeof dependencies[name] !== "function") {
            throw new TypeError("USER_IMAGE_SERVICE_RESOLVER_DEPENDENCY_MISSING_" + name.toUpperCase());
        }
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

        // Fail closed unless the authenticated AsyncLocalStorage identity matches.
        if (dependencies.getCurrentUserId() !== userId) {
            throw makeError("IMAGE_GENERATION_USER_CONTEXT_MISMATCH", 403);
        }

        const store = dependencies.getCredentialStore();
        if (!store || typeof store.getProviderCredentials !== "function") {
            throw makeError("IMAGE_PROVIDER_CREDENTIAL_STORE_UNAVAILABLE", 503);
        }

        const credentials = await store.getProviderCredentials(userId, "cloudflare_flux");
        const aiHordeCredentials = await store.getProviderCredentials(userId, "ai_horde");
        let aiHordeApiKey = null;
        if (aiHordeCredentials !== null && aiHordeCredentials !== undefined) {
            const candidate = aiHordeCredentials.apiKey;
            if (typeof candidate !== "string" || !candidate.trim() || candidate.trim() === "0000000000") {
                throw makeError("IMAGE_GENERATION_USER_AI_HORDE_CREDENTIALS_INVALID", 403);
            }
            aiHordeApiKey = candidate.trim();
        }
        if (!credentials) {
            throw makeError("IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_REQUIRED", 403);
        }

        if (
            typeof credentials.accountId !== "string" ||
            !/^[a-f0-9]{32}$/i.test(credentials.accountId) ||
            typeof credentials.apiToken !== "string" ||
            !credentials.apiToken.trim()
        ) {
            throw makeError("IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_INVALID", 403);
        }

        // Online requests get a fresh service instance with only this user's credentials.
        // No process.env credential fallback and no cross-user service cache is used.
        const serviceOptions = {
            accountId: credentials.accountId,
            apiToken: credentials.apiToken,
            userCredentialsOnly: true
        };
        if (aiHordeApiKey) serviceOptions.aiHordeApiKey = aiHordeApiKey;

        const pollinationsCooldownStore = typeof dependencies.getPollinationsCooldownStore === "function"
            ? dependencies.getPollinationsCooldownStore()
            : null;
        if (
            pollinationsCooldownStore &&
            typeof pollinationsCooldownStore.reservePollinationsSlot === "function" &&
            typeof pollinationsCooldownStore.extendPollinationsCooldown === "function"
        ) {
            serviceOptions.allowSharedPollinationsFallback = true;
            serviceOptions.pollinationsCooldownStore = pollinationsCooldownStore;
        }

        const service = dependencies.createService(serviceOptions);

        if (typeof service?.generateImage !== "function") {
            throw makeError("IMAGE_GENERATION_SERVICE_UNAVAILABLE", 503);
        }

        return service;
    }

    return Object.freeze({ getImageGenerationService });
}

module.exports = { createUserImageGenerationServiceResolver };
