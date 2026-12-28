"use strict";

const USER_ID_PATTERN = /^USER_\d{3,}$/;
const PROVIDER_ID_PATTERN = /^(cloudflare_flux|ai_horde|pollinations)$/;

function sendJson(res, status, body) {
    return res.status(status).json(body);
}

function getAuthenticatedUserId(req) {
    const userId = req?.user?.userId;
    if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) {
        return null;
    }
    return userId;
}

function isCredentialValidationError(code) {
    return typeof code === "string" && (
        code.startsWith("INVALID_IMAGE_PROVIDER_CREDENTIAL_") ||
        code === "UNSUPPORTED_IMAGE_PROVIDER_CREDENTIAL_PROVIDER" ||
        code === "AI_HORDE_PERSONAL_API_KEY_REQUIRED" ||
        code === "POLLINATIONS_USER_SECRET_KEY_REQUIRED"
    );
}

function createImageProviderCredentialsRoute(dependencies = {}) {
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_CREDENTIAL_ROUTE_DEPENDENCIES");
    }
    if (typeof dependencies.getCredentialStore !== "function") {
        throw new TypeError("IMAGE_PROVIDER_CREDENTIAL_STORE_RESOLVER_REQUIRED");
    }
    if (typeof dependencies.isOnlineEnvironment !== "function") {
        throw new TypeError("IMAGE_PROVIDER_CREDENTIAL_ONLINE_CHECK_REQUIRED");
    }

    function getStore() {
        if (!dependencies.isOnlineEnvironment()) return null;
        const store = dependencies.getCredentialStore();
        if (!store ||
            typeof store.getProviderCredentialStatuses !== "function" ||
            typeof store.setProviderCredentials !== "function" ||
            typeof store.deleteProviderCredentials !== "function") {
            throw new Error("IMAGE_PROVIDER_CREDENTIAL_STORE_UNAVAILABLE");
        }
        return store;
    }

    async function getStatus(req, res) {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
            return sendJson(res, 403, { success: false, error: "INVALID_USER_ID" });
        }

        let store;
        try {
            store = getStore();
        } catch (error) {
            const code = error?.message === "IMAGE_PROVIDER_CREDENTIAL_STORE_UNAVAILABLE"
                ? error.message
                : "IMAGE_PROVIDER_CREDENTIALS_UNAVAILABLE";
            return sendJson(res, 503, { success: false, error: code });
        }
        if (!store) {
            return sendJson(res, 503, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIALS_ONLINE_REQUIRED"
            });
        }

        try {
            const providers = await store.getProviderCredentialStatuses(userId);
            return sendJson(res, 200, { success: true, providers });
        } catch {
            return sendJson(res, 500, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIAL_STATUS_FAILED"
            });
        }
    }

    async function setCredentials(req, res) {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
            return sendJson(res, 403, { success: false, error: "INVALID_USER_ID" });
        }

        const providerId = req?.params?.providerId;
        if (typeof providerId !== "string" || !PROVIDER_ID_PATTERN.test(providerId)) {
            return sendJson(res, 400, { success: false, error: "UNSUPPORTED_IMAGE_PROVIDER_CREDENTIAL_PROVIDER" });
        }

        const body = req?.body;
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 1 || !Object.prototype.hasOwnProperty.call(body, "credentials")) {
            return sendJson(res, 400, { success: false, error: "INVALID_IMAGE_PROVIDER_CREDENTIAL_REQUEST" });
        }

        let store;
        try {
            store = getStore();
        } catch {
            return sendJson(res, 503, { success: false, error: "IMAGE_PROVIDER_CREDENTIALS_UNAVAILABLE" });
        }
        if (!store) {
            return sendJson(res, 503, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIALS_ONLINE_REQUIRED"
            });
        }

        try {
            const result = await store.setProviderCredentials(userId, providerId, body.credentials);
            return sendJson(res, 200, {
                success: true,
                providerId: result.providerId,
                configured: result.configured,
                updatedAt: result.updatedAt
            });
        } catch (error) {
            const code = error?.code || error?.message;
            if (isCredentialValidationError(code)) {
                return sendJson(res, 400, { success: false, error: code });
            }
            return sendJson(res, 500, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIAL_SAVE_FAILED"
            });
        }
    }

    async function deleteCredentials(req, res) {
        const userId = getAuthenticatedUserId(req);
        if (!userId) {
            return sendJson(res, 403, { success: false, error: "INVALID_USER_ID" });
        }

        const providerId = req?.params?.providerId;
        if (typeof providerId !== "string" || !PROVIDER_ID_PATTERN.test(providerId)) {
            return sendJson(res, 400, { success: false, error: "UNSUPPORTED_IMAGE_PROVIDER_CREDENTIAL_PROVIDER" });
        }

        let store;
        try {
            store = getStore();
        } catch {
            return sendJson(res, 503, { success: false, error: "IMAGE_PROVIDER_CREDENTIALS_UNAVAILABLE" });
        }
        if (!store) {
            return sendJson(res, 503, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIALS_ONLINE_REQUIRED"
            });
        }

        try {
            const result = await store.deleteProviderCredentials(userId, providerId);
            return sendJson(res, 200, {
                success: true,
                providerId: result.providerId,
                deleted: result.deleted
            });
        } catch {
            return sendJson(res, 500, {
                success: false,
                error: "IMAGE_PROVIDER_CREDENTIAL_DELETE_FAILED"
            });
        }
    }

    return Object.freeze({ getStatus, setCredentials, deleteCredentials });
}

module.exports = { createImageProviderCredentialsRoute };
