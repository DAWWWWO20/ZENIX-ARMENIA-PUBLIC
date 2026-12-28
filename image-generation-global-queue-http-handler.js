"use strict";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID_PATTERN = /^USER_\d{3,}$/;
const ACTIVE_QUEUE_STATUSES = new Set(["QUEUED", "CLAIMED", "PROVIDER_STARTED"]);
const ROUTE_REPLAY_STATUSES = new Set(["COMPLETED", "FAILED", "RECOVERY_REQUIRED"]);

function safeErrorCode(error) {
    const value = error?.code;
    return typeof value === "string" && /^[A-Z0-9_]{1,100}$/.test(value)
        ? value
        : "IMAGE_GLOBAL_QUEUE_UNAVAILABLE";
}

function createImageGenerationGlobalQueueHttpHandler(dependencies) {
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) {
        throw new TypeError("IMAGE_GLOBAL_QUEUE_HTTP_DEPENDENCIES_REQUIRED");
    }

    const queue = dependencies.queue;
    const imageGenerationRoute = dependencies.imageGenerationRoute;
    const isOnlineEnvironment = typeof dependencies.isOnlineEnvironment === "function"
        ? dependencies.isOnlineEnvironment
        : () => dependencies.isOnlineEnvironment === true;
    const isReady = typeof dependencies.isReady === "function"
        ? dependencies.isReady
        : () => dependencies.isReady !== false;

    if (typeof imageGenerationRoute !== "function") {
        throw new TypeError("IMAGE_GLOBAL_QUEUE_HTTP_ROUTE_REQUIRED");
    }

    if (typeof isOnlineEnvironment !== "function" || typeof isReady !== "function") {
        throw new TypeError("IMAGE_GLOBAL_QUEUE_HTTP_READINESS_REQUIRED");
    }

    if (queue && typeof queue.enqueue !== "function") {
        throw new TypeError("IMAGE_GLOBAL_QUEUE_HTTP_QUEUE_INVALID");
    }

    return async function imageGenerationGlobalQueueHttpHandler(req, res) {
        // Keep the established local path completely unchanged.
        if (!isOnlineEnvironment()) {
            return imageGenerationRoute(req, res);
        }

        if (!queue || !isReady()) {
            return res.status(503).json({
                success: false,
                error: "IMAGE_GLOBAL_QUEUE_NOT_READY"
            });
        }

        const userId = req?.user?.userId;
        const body = req?.body && typeof req.body === "object" && !Array.isArray(req.body)
            ? req.body
            : {};
        const chatId = body.chatId;
        const requestId = body.requestId;
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";

        // Delegate malformed requests to the established route so it preserves
        // its existing validation and response contract.
        if (
            typeof userId !== "string" || !USER_ID_PATTERN.test(userId) ||
            typeof chatId !== "string" || !UUID_PATTERN.test(chatId) ||
            typeof requestId !== "string" || !UUID_PATTERN.test(requestId) ||
            !prompt || prompt.length > 4000
        ) {
            return imageGenerationRoute(req, res);
        }

        try {
            const queueStatus = await queue.enqueue({
                userId,
                chatId,
                requestId,
                prompt
            });

            if (!queueStatus || typeof queueStatus.status !== "string") {
                throw Object.assign(new Error("IMAGE_GLOBAL_QUEUE_STATUS_INVALID"), {
                    code: "IMAGE_GLOBAL_QUEUE_STATUS_INVALID"
                });
            }

            if (ROUTE_REPLAY_STATUSES.has(queueStatus.status)) {
                // Reuse the journal for final attachments, terminal errors, and
                // supported AI Horde recovery. No second queue job is created.
                return imageGenerationRoute(req, res);
            }

            if (ACTIVE_QUEUE_STATUSES.has(queueStatus.status)) {
                return res.status(202).json({
                    success: false,
                    status: "IN_PROGRESS",
                    requestId,
                    queueStatus: queueStatus.status
                });
            }

            throw Object.assign(new Error("IMAGE_GLOBAL_QUEUE_STATUS_UNSUPPORTED"), {
                code: "IMAGE_GLOBAL_QUEUE_STATUS_UNSUPPORTED"
            });
        } catch (error) {
            const code = safeErrorCode(error);
            const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
                ? error.status
                : code === "IMAGE_GLOBAL_QUEUE_IDEMPOTENCY_CONFLICT"
                    ? 409
                    : code === "IMAGE_GLOBAL_QUEUE_IDENTITY_INVALID" || code === "IMAGE_GLOBAL_QUEUE_PROMPT_INVALID"
                        ? 400
                        : 503;

            return res.status(status).json({
                success: false,
                error: code,
                requestId
            });
        }
    };
}

module.exports = { createImageGenerationGlobalQueueHttpHandler };
