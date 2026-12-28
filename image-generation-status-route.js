"use strict";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID_PATTERN = /^USER_\d{3,}$/;

function sendJson(res, status, body) {
    return res.status(status).json(body);
}

function createImageGenerationStatusRoute(dependencies) {
    if (!dependencies || typeof dependencies !== "object") {
        throw new Error("IMAGE_GENERATION_STATUS_DEPENDENCIES_REQUIRED");
    }

    if (
        typeof dependencies.usersDirectory !== "string" ||
        !dependencies.usersDirectory.trim()
    ) {
        throw new Error("IMAGE_GENERATION_STATUS_USERS_DIRECTORY_REQUIRED");
    }

    const requestStore = dependencies.requestStore;
    if (typeof requestStore?.getImageGenerationRequest !== "function") {
        throw new Error("IMAGE_GENERATION_STATUS_STORE_MISSING_GETIMAGEGENERATIONREQUEST");
    }

    // Expose only recovery availability, never the lease token hash or external Horde ID.
    const getRecoveryAvailability = record => {
        const eligible =
            record?.phase === "PROVIDER_STARTED" &&
            record?.providerRequest?.providerId === "ai_horde";
        if (!eligible) {
            return Object.freeze({ recoveryAvailable: false, recoveryInProgress: false });
        }

        const expiresAt = record?.recoveryLease?.expiresAt;
        const active = Number.isSafeInteger(expiresAt) && expiresAt > Date.now();
        return Object.freeze({
            recoveryAvailable: !active,
            recoveryInProgress: active
        });
    };

    return async function imageGenerationStatusRoute(req, res) {
        if (typeof res.set === "function") {
            res.set("Cache-Control", "no-store");
        }

        const userId = req.user?.userId;
        const chatId = req.params?.chatId;
        const requestId = req.params?.requestId;

        if (
            typeof userId !== "string" ||
            !USER_ID_PATTERN.test(userId) ||
            typeof chatId !== "string" ||
            !UUID_PATTERN.test(chatId) ||
            typeof requestId !== "string" ||
            !UUID_PATTERN.test(requestId)
        ) {
            return sendJson(res, 400, {
                success: false,
                error: "INVALID_IMAGE_GENERATION_STATUS_REQUEST"
            });
        }

        try {
            // Read-only lookup. This route never claims, advances, reserves,
            // commits, releases, or starts an image-generation request.
            const record = await requestStore.getImageGenerationRequest({
                usersDirectory: dependencies.usersDirectory,
                userId,
                chatId,
                requestId
            });

            if (!record) {
                return sendJson(res, 409, {
                    success: false,
                    status: "RECOVERY_REQUIRED",
                    error: "IMAGE_GENERATION_REQUEST_NOT_FOUND",
                    requestId,
                    recoveryRequired: true
                });
            }

            // Defense in depth in addition to the request-store identity checks.
            if (
                record.userId !== userId ||
                typeof record.chatId !== "string" ||
                record.chatId.toLowerCase() !== chatId.toLowerCase() ||
                typeof record.requestId !== "string" ||
                record.requestId.toLowerCase() !== requestId.toLowerCase()
            ) {
                return sendJson(res, 404, {
                    success: false,
                    status: "RECOVERY_REQUIRED",
                    error: "IMAGE_GENERATION_REQUEST_NOT_FOUND",
                    requestId,
                    recoveryRequired: true
                });
            }

            if (record.status === "COMPLETED") {
                if (!record.attachment || typeof record.attachment !== "object") {
                    return sendJson(res, 503, {
                        success: false,
                        status: "RECOVERY_REQUIRED",
                        error: "IMAGE_GENERATION_COMPLETED_ATTACHMENT_MISSING",
                        requestId,
                        recoveryRequired: true
                    });
                }

                return sendJson(res, 200, {
                    success: true,
                    status: "COMPLETED",
                    reused: true,
                    requestId,
                    assistantMessageId: record.assistantMessageId,
                    attachments: [record.attachment],
                    downloadUrl: record.attachment.id
                        ? "/api/chats/" + chatId + "/attachments/" + record.attachment.id
                        : undefined
                });
            }

            if (record.status === "FAILED") {
                return sendJson(res, 200, {
                    success: false,
                    status: "FAILED",
                    error: record.errorCode || "IMAGE_GENERATION_REQUEST_FAILED",
                    requestId,
                    recoveryRequired: false
                });
            }

            const recoveryAvailability = getRecoveryAvailability(record);

            if (record.status === "RECOVERY_REQUIRED") {
                return sendJson(res, 409, {
                    success: false,
                    status: "RECOVERY_REQUIRED",
                    error: record.errorCode || "IMAGE_GENERATION_RECOVERY_REQUIRED",
                    requestId,
                    recoveryRequired: true,
                    ...recoveryAvailability
                });
            }

            return sendJson(res, 202, {
                success: false,
                status: "IN_PROGRESS",
                requestId,
                ...recoveryAvailability
            });
        } catch (error) {
            const code = error?.code || error?.message;
            console.error(
                "ZENIX IMAGE GENERATION STATUS ERROR:",
                typeof code === "string" && /^[A-Z0-9_]{1,100}$/.test(code)
                    ? code
                    : "IMAGE_GENERATION_STATUS_LOOKUP_FAILED"
            );

            return sendJson(res, 503, {
                success: false,
                status: "RECOVERY_REQUIRED",
                error: "IMAGE_GENERATION_STATUS_UNAVAILABLE",
                requestId,
                recoveryRequired: true
            });
        }
    };
}

module.exports = {
    createImageGenerationStatusRoute
};
