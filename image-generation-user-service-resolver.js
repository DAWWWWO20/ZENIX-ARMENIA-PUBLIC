"use strict";

const USER_ID_PATTERN = /^USER_\d{3,}$/;

function makeError(code, status = 503) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function isValidCloudflareCredentials(credentials) {
    return Boolean(
        credentials &&
        typeof credentials === "object" &&
        !Array.isArray(credentials) &&
        typeof credentials.accountId === "string" &&
        /^[a-f0-9]{32}$/i.test(credentials.accountId) &&
        typeof credentials.apiToken === "string" &&
        credentials.apiToken === credentials.apiToken.trim() &&
        credentials.apiToken.length >= 8 &&
        credentials.apiToken.length <= 4096 &&
        !/[\u0000-\u001f\u007f]/.test(credentials.apiToken)
    );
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
        let selectedCloudflareCredentials = credentials;

        // Personal credentials have priority. Shared Render credentials are used
        // only when this user has not configured personal Cloudflare credentials.
        if (credentials === null || credentials === undefined) {
            let sharedCredentials = null;

            if (typeof dependencies.getCloudflareCredentials === "function") {
                try {
                    sharedCredentials = await dependencies.getCloudflareCredentials();
                } catch {
                    throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_UNAVAILABLE", 503);
                }
            }

            if (sharedCredentials === null || sharedCredentials === undefined) {
                throw makeError("IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_REQUIRED", 503);
            }

            if (!isValidCloudflareCredentials(sharedCredentials)) {
                throw makeError("IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_INVALID", 503);
            }

            selectedCloudflareCredentials = sharedCredentials;
        } else if (!isValidCloudflareCredentials(credentials)) {
            // Do not hide invalid personal credentials by silently falling back.
            throw makeError("IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_INVALID", 403);
        }

        // Each online request gets a fresh service instance. The selected key is
        // either this user's personal key or the explicitly configured shared key.
        const serviceOptions = {
            accountId: selectedCloudflareCredentials.accountId,
            apiToken: selectedCloudflareCredentials.apiToken,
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
