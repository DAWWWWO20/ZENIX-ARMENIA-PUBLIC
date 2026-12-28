"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = Object.freeze({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp"
});

function makeError(code, status) {
    const error = new Error(code);
    error.code = code;
    if (Number.isInteger(status)) error.status = status;
    return error;
}

function safeErrorCode(error) {
    const value = error?.code || error?.message;
    return typeof value === "string" && /^[A-Z0-9_]{1,100}$/.test(value)
        ? value
        : "IMAGE_GENERATION_FAILED";
}

function throwIfQueueAborted(signal) {
    if (!signal?.aborted) return;
    const reason = signal.reason;
    if (reason instanceof Error && typeof reason.code === "string" &&
        /^[A-Z0-9_]{1,100}$/.test(reason.code)) {
        throw reason;
    }
    throw makeError("IMAGE_GENERATION_ABORTED", 409);
}

function sendJson(res, status, body) {
    return res.status(status).json(body);
}

async function createStagingUpload({ attachmentsDirectory, chatId, image }) {
    const extension = IMAGE_TYPES[image.mimeType];
    if (
        !Buffer.isBuffer(image.buffer) ||
        image.buffer.length < 1 ||
        !extension ||
        image.extension !== extension
    ) {
        throw makeError("IMAGE_GENERATION_OUTPUT_INVALID", 502);
    }

    const root = path.resolve(attachmentsDirectory);
    const rootInfo = await fs.lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
        throw makeError("IMAGE_ATTACHMENT_ROOT_INVALID", 500);
    }

    const stagingRoot = path.join(root, ".staging");
    await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    const stagingRootInfo = await fs.lstat(stagingRoot);
    if (!stagingRootInfo.isDirectory() || stagingRootInfo.isSymbolicLink()) {
        throw makeError("IMAGE_STAGING_ROOT_INVALID", 500);
    }

    const stagingDirectory = path.join(stagingRoot, crypto.randomUUID());
    await fs.mkdir(stagingDirectory, { recursive: false, mode: 0o700 });

    const attachmentId = crypto.randomUUID();
    const tempPath = path.join(stagingDirectory, attachmentId + ".upload");
    const name = "generated-image-" + attachmentId + "." + extension;
    let handle;

    try {
        handle = await fs.open(tempPath, "wx", 0o600);
        await handle.writeFile(image.buffer);
        await handle.sync();
        await handle.close();
        handle = null;

        const info = await fs.lstat(tempPath);
        if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            info.size !== image.buffer.length
        ) {
            throw makeError("IMAGE_STAGING_FILE_INVALID", 500);
        }

        return {
            stagingDirectory,
            attachmentId,
            name,
            upload: {
                stagingDirectory,
                files: [{
                    id: attachmentId,
                    originalName: name,
                    extension,
                    mimeType: image.mimeType,
                    size: image.buffer.length,
                    kind: "image",
                    tempPath
                }]
            }
        };
    } catch (error) {
        if (handle) await handle.close().catch(() => {});
        await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
}

function createImageGenerationRoute(dependencies) {
    if (!dependencies || typeof dependencies !== "object") {
        throw new Error("IMAGE_GENERATION_ROUTE_DEPENDENCIES_REQUIRED");
    }

    const requiredFunctions = [
        "ensureUserStorage",
        "loadUserChats",
        "loadChatHistory",
        "loadUserHistory",
        "saveChatState",
        "reserveUsageBatch",
        "commitUsageBatch",
        "releaseUsageBatch",
        "commitChatAttachments",
        "getImageGenerationService",
        "withChatStorageLock"
    ];

    for (const name of requiredFunctions) {
        if (typeof dependencies[name] !== "function") {
            throw new Error("IMAGE_GENERATION_DEPENDENCY_MISSING_" + name.toUpperCase());
        }
    }

    const requestStore = dependencies.requestStore;
    for (const name of [
        "claimImageGenerationRequest",
        "advanceImageGenerationRequest",
        "failImageGenerationRequest"
    ]) {
        if (typeof requestStore?.[name] !== "function") {
            throw new Error("IMAGE_GENERATION_REQUEST_STORE_MISSING_" + name.toUpperCase());
        }
    }

    if (typeof dependencies.usersDirectory !== "string" || !dependencies.usersDirectory.trim()) {
        throw new Error("IMAGE_GENERATION_USERS_DIRECTORY_REQUIRED");
    }

    return async function imageGenerationRoute(req, res) {
        const online = typeof dependencies.isOnlineEnvironment === "function"
            ? dependencies.isOnlineEnvironment()
            : dependencies.isOnlineEnvironment === true;

        // Online mode is supported when Neon object storage is configured.
        // Missing or invalid storage is rejected by the dependency checks below.

        const userId = req.user?.userId;
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
            ? req.body
            : {};
        const chatId = body.chatId;
        const requestId = body.requestId;
        const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        const queueSignal = req.zenixImageGenerationQueueSignal;

        if (queueSignal !== undefined && (
            !queueSignal || typeof queueSignal.aborted !== "boolean" ||
            typeof queueSignal.addEventListener !== "function"
        )) {
            return sendJson(res, 400, {
                success: false,
                error: "IMAGE_GENERATION_ABORT_SIGNAL_INVALID"
            });
        }

        if (
            typeof userId !== "string" ||
            !/^USER_\d{3,}$/.test(userId) ||
            typeof chatId !== "string" ||
            !UUID_PATTERN.test(chatId) ||
            typeof requestId !== "string" ||
            !UUID_PATTERN.test(requestId) ||
            !prompt ||
            prompt.length > 4000
        ) {
            return sendJson(res, 400, {
                success: false,
                error: "INVALID_IMAGE_GENERATION_REQUEST"
            });
        }

        const queueAttempt = Number.isSafeInteger(req.zenixImageGenerationQueueAttempt)
            ? req.zenixImageGenerationQueueAttempt
            : 0;
        const requestOptions = {
            usersDirectory: dependencies.usersDirectory,
            userId,
            chatId,
            requestId,
            prompt,
            ...(queueAttempt > 0 ? { queueAttempt } : {})
        };

        let quotaAttempt = queueAttempt;
        const createQuotaContext = () => ({
            userId,
            ...(online
                ? {
                    storageMode: "neon",
                    dbPool: dependencies.dbPool
                }
                : {
                    storageMode: "local",
                    usersDirectory: dependencies.usersDirectory
                }),
            idempotencyKey: quotaAttempt > 0
                ? "image-generation:" + requestId.toLowerCase() + ":attempt:" + quotaAttempt
                : "image-generation:" + requestId.toLowerCase()
        });

        let requestClaimed = false;
        let providerStarted = false;
        let providerOutcomeKnownFailed = false;
        let providerSucceeded = false;
        let quotaReservationIds = [];
        let attachmentRollback = null;
        let stagingDirectory = null;
        let chatSaveStarted = false;
        let quotaCommitted = false;
        let originalChatHistory = null;
        let originalChats = null;
        let originalGeneralHistory = null;
        let storagePaths = null;
        let imageObjectStorage = null;
        let storedAttachment = null;
        let assistantMessage = null;
        let recoveryLeaseToken = null;
        let recoveryLeaseHeartbeatStop = null;
        let recoveryLeaseLost = false;
        let providerRecovery = false;
        let providerRecoveryRecord = null;

        const startRecoveryLeaseHeartbeat = () => {
            if (!recoveryLeaseToken || recoveryLeaseHeartbeatStop) return;
            if (typeof requestStore.renewImageGenerationRecoveryLease !== "function") {
                throw makeError("IMAGE_GENERATION_RECOVERY_LEASE_UNAVAILABLE", 503);
            }

            let stopped = false;
            let pending = Promise.resolve();
            const timer = setInterval(() => {
                if (stopped || recoveryLeaseLost) return;
                pending = pending.then(async () => {
                    if (stopped || recoveryLeaseLost) return;
                    try {
                        const renewed = await requestStore.renewImageGenerationRecoveryLease({
                            ...requestOptions,
                            leaseToken: recoveryLeaseToken,
                            leaseDurationMs: 30000
                        });
                        if (renewed?.renewed !== true) {
                            throw makeError("IMAGE_REQUEST_RECOVERY_LEASE_LOST", 409);
                        }
                    } catch (error) {
                        recoveryLeaseLost = true;
                        console.error(
                            "ZENIX IMAGE RECOVERY LEASE HEARTBEAT ERROR:",
                            safeErrorCode(error)
                        );
                    }
                });
            }, 10000);
            if (typeof timer.unref === "function") timer.unref();

            recoveryLeaseHeartbeatStop = async () => {
                stopped = true;
                clearInterval(timer);
                await pending;
                recoveryLeaseHeartbeatStop = null;
            };
        };

        const stopRecoveryLeaseHeartbeat = async () => {
            const stop = recoveryLeaseHeartbeatStop;
            if (stop) await stop();
        };

        try {
            if (online) {
                if (typeof dependencies.imageObjectStorage !== "function") {
                    throw makeError("IMAGE_GENERATION_STORAGE_NOT_CONFIGURED", 503);
                }

                imageObjectStorage = dependencies.imageObjectStorage();

                if (
                    !imageObjectStorage ||
                    typeof imageObjectStorage.putImage !== "function" ||
                    typeof imageObjectStorage.deleteImage !== "function"
                ) {
                    throw makeError("IMAGE_GENERATION_STORAGE_NOT_CONFIGURED", 503);
                }
            } else {
                storagePaths = dependencies.ensureUserStorage(userId);
                if (
                    !storagePaths ||
                    typeof storagePaths.attachmentsDirectory !== "string" ||
                    !storagePaths.attachmentsDirectory.trim()
                ) {
                    throw makeError("IMAGE_ATTACHMENT_STORAGE_UNAVAILABLE", 503);
                }
            }

            // Construct the provider before claiming or reserving quota so a missing
            // API key cannot leave a request or reservation behind.
            const imageService = await dependencies.getImageGenerationService(userId);
            if (typeof imageService?.generateImage !== "function") {
                throw makeError("IMAGE_GENERATION_SERVICE_UNAVAILABLE", 503);
            }

            const chatExists = await dependencies.withChatStorageLock(
                userId,
                async () => {
                    const chats = await dependencies.loadUserChats();
                    if (!Array.isArray(chats)) {
                        throw makeError("INVALID_USER_CHATS_FILE", 500);
                    }
                    return chats.some(item => item?.id === chatId);
                }
            );

            if (!chatExists) {
                return sendJson(res, 404, {
                    success: false,
                    error: "CHAT_NOT_FOUND"
                });
            }

            const claim = await requestStore.claimImageGenerationRequest(requestOptions);
            requestClaimed = true;

            if (!claim?.created) {
                const record = claim?.record;
                if (claim?.status === "COMPLETED" && record?.attachment) {
                    return sendJson(res, 200, {
                        success: true,
                        reused: true,
                        requestId,
                        assistantMessageId: record.assistantMessageId,
                        attachments: [record.attachment],
                        downloadUrl: "/api/chats/" + chatId + "/attachments/" + record.attachment.id
                    });
                }

                const hasRecoverableHordeRequest =
                    ["IN_PROGRESS", "RECOVERY_REQUIRED"].includes(claim?.status) &&
                    record?.phase === "PROVIDER_STARTED" &&
                    record?.providerRequest?.providerId === "ai_horde";

                if (hasRecoverableHordeRequest) {
                    if (typeof requestStore.claimImageGenerationRecovery !== "function") {
                        return sendJson(res, 409, {
                            success: false,
                            error: "IMAGE_GENERATION_RECOVERY_UNAVAILABLE",
                            requestId
                        });
                    }

                    const recoveryClaim = await requestStore.claimImageGenerationRecovery(
                        requestOptions,
                        { leaseDurationMs: 30000 }
                    );

                    if (
                        recoveryClaim?.claimed === true &&
                        typeof recoveryClaim.leaseToken === "string" &&
                        recoveryClaim.providerRequest?.providerId === "ai_horde" &&
                        recoveryClaim.record
                    ) {
                        providerRecovery = true;
                        providerRecoveryRecord = recoveryClaim.record;
                        recoveryLeaseToken = recoveryClaim.leaseToken;
                        providerStarted = true;
                        startRecoveryLeaseHeartbeat();
                    } else {
                        return sendJson(res, 202, {
                            success: false,
                            status: "IN_PROGRESS",
                            recovery: true,
                            requestId
                        });
                    }
                }

                if (!providerRecovery) {
                    if (claim?.status === "IN_PROGRESS") {
                        return sendJson(res, 202, {
                            success: false,
                            status: "IN_PROGRESS",
                            requestId
                        });
                    }

                    if (claim?.status === "RECOVERY_REQUIRED") {
                        return sendJson(res, 409, {
                            success: false,
                            error: "IMAGE_GENERATION_RECOVERY_REQUIRED",
                            requestId
                        });
                    }

                    return sendJson(res, 409, {
                        success: false,
                        error: claim?.status === "FAILED"
                            ? (record?.errorCode || "IMAGE_GENERATION_REQUEST_FAILED")
                            : "IMAGE_GENERATION_REQUEST_CONFLICT",
                        requestId
                    });
                }
            }

            const journalRecord = providerRecovery ? providerRecoveryRecord : claim.record;
            const journalPhase = journalRecord?.phase || "CLAIMED";
            if (Number.isSafeInteger(journalRecord?.quotaAttempt)) {
                quotaAttempt = journalRecord.quotaAttempt;
            }

            const quotaContext = createQuotaContext();
            const isUuid = value => typeof value === "string" && UUID_PATTERN.test(value);

            if (providerRecovery) {
                if (journalPhase !== "PROVIDER_STARTED") {
                    throw makeError("IMAGE_GENERATION_RESUME_PHASE_UNSAFE", 409);
                }
                if (
                    !Array.isArray(journalRecord.reservationIds) ||
                    journalRecord.reservationIds.length !== 1 ||
                    !isUuid(journalRecord.reservationIds[0])
                ) {
                    throw makeError("IMAGE_GENERATION_RECOVERY_RESERVATION_INVALID", 409);
                }
                // The accepted AI Horde job already owns this reservation.
                // Recovery must never reserve the same image quota a second time.
                quotaReservationIds = [...journalRecord.reservationIds];
                providerStarted = true;
            } else {
                if (!["CLAIMED", "QUOTA_RESERVED"].includes(journalPhase)) {
                    throw makeError("IMAGE_GENERATION_RESUME_PHASE_UNSAFE", 409);
                }

                const batch = await dependencies.reserveUsageBatch({
                    ...quotaContext,
                    reservations: [{ metric: "image_generation", units: 1 }]
                });

                const reservations = batch?.reservations;
                if (
                    !Array.isArray(reservations) ||
                    reservations.length !== 1 ||
                    reservations[0]?.metric !== "image_generation" ||
                    reservations[0]?.units !== 1 ||
                    reservations[0]?.status !== "RESERVED" ||
                    !isUuid(reservations[0]?.reservationId)
                ) {
                    const ids = Array.isArray(reservations)
                        ? reservations.map(item => item?.reservationId).filter(isUuid)
                        : [];
                    if (ids.length) {
                        await dependencies.releaseUsageBatch({
                            ...quotaContext,
                            reservationIds: ids
                        }).catch(() => {});
                    }
                    throw makeError("IMAGE_GENERATION_QUOTA_RESERVATION_INVALID", 500);
                }

                quotaReservationIds = [reservations[0].reservationId];
                if (journalPhase === "CLAIMED") {
                    await requestStore.advanceImageGenerationRequest({
                        ...requestOptions,
                        expectedPhase: "CLAIMED",
                        nextPhase: "QUOTA_RESERVED",
                        patch: { reservationIds: quotaReservationIds }
                    });
                } else if (
                    !Array.isArray(journalRecord.reservationIds) ||
                    journalRecord.reservationIds.length !== 1 ||
                    journalRecord.reservationIds[0] !== quotaReservationIds[0]
                ) {
                    throw makeError("IMAGE_GENERATION_RESUME_RESERVATION_MISMATCH", 409);
                }
            }

            let providerStartSignaled = providerRecovery;

            const markProviderStarted = async () => {
                throwIfQueueAborted(queueSignal);
                if (providerStartSignaled) {
                    throw makeError("IMAGE_PROVIDER_START_ALREADY_RECORDED", 500);
                }

                await requestStore.advanceImageGenerationRequest({
                    ...requestOptions,
                    expectedPhase: "QUOTA_RESERVED",
                    nextPhase: "PROVIDER_STARTED"
                });

                providerStarted = true;
                providerStartSignaled = true;

                const globalQueueOnProviderStart =
                    req.zenixImageGenerationQueueOnProviderStart;

                if (globalQueueOnProviderStart !== undefined) {
                    if (typeof globalQueueOnProviderStart !== "function") {
                        providerOutcomeKnownFailed = true;
                        throw makeError(
                            "IMAGE_GLOBAL_QUEUE_PROVIDER_START_CALLBACK_INVALID",
                            500
                        );
                    }

                    try {
                        const recorded = await globalQueueOnProviderStart();

                        if (recorded !== true) {
                            throw makeError(
                                "IMAGE_GLOBAL_QUEUE_PROVIDER_START_NOT_CONFIRMED",
                                503
                            );
                        }
                    } catch (error) {
                        // The provider runner awaits this callback before invoking
                        // its adapter, so a failed queue marker means no provider ran.
                        providerOutcomeKnownFailed = true;
                        throw error;
                    }
                }
            };

            let generated;
            try {
                if (providerRecovery) {
                    throwIfQueueAborted(queueSignal);
                    if (typeof imageService.resumeAiHordeImage !== "function") {
                        throw makeError("IMAGE_GENERATION_HORDE_RECOVERY_UNAVAILABLE", 503);
                    }
                    generated = await imageService.resumeAiHordeImage(
                        journalRecord.providerRequest,
                        { signal: queueSignal }
                    );
                } else {
                    generated = await imageService.generateImage({
                        prompt,
                        signal: queueSignal,
                        onProviderStart: markProviderStarted,
                        onProviderAccepted: async providerRequest => {
                            if (providerRequest?.providerId !== "ai_horde") {
                                throw makeError("IMAGE_PROVIDER_REQUEST_JOURNAL_UNAVAILABLE", 503);
                            }

                            if (typeof requestStore.recordImageGenerationProviderRequestAndClaimRecovery === "function") {
                                const acceptedLease = await requestStore.recordImageGenerationProviderRequestAndClaimRecovery(
                                    {
                                        ...requestOptions,
                                        providerRequest
                                    },
                                    { leaseDurationMs: 30000 }
                                );

                                if (
                                    acceptedLease?.claimed !== true ||
                                    typeof acceptedLease.leaseToken !== "string"
                                ) {
                                    throw makeError("IMAGE_PROVIDER_RECOVERY_LEASE_UNAVAILABLE", 503);
                                }

                                recoveryLeaseToken = acceptedLease.leaseToken;
                                startRecoveryLeaseHeartbeat();
                                return;
                            }

                            // Preserve the pre-4E2 local journal contract. The online
                            // Neon store always takes the atomic lease path above.
                            if (typeof requestStore.recordImageGenerationProviderRequest === "function") {
                                await requestStore.recordImageGenerationProviderRequest({
                                    ...requestOptions,
                                    providerRequest
                                });
                                return;
                            }

                            throw makeError("IMAGE_PROVIDER_REQUEST_JOURNAL_UNAVAILABLE", 503);
                        }
                    });
                }

                if (recoveryLeaseLost) {
                    throw makeError("IMAGE_REQUEST_RECOVERY_LEASE_LOST", 409);
                }
            } catch (providerError) {
                const status = Number(providerError?.status);
                providerOutcomeKnownFailed =
                    providerOutcomeKnownFailed ||
                    (
                        providerError?.code !== "IMAGE_REQUEST_RECOVERY_LEASE_LOST" &&
                        Number.isInteger(status) && status >= 400 && status < 500 && status !== 408
                    );
                throw providerError;
            }

            if (!providerStartSignaled) {
                throw makeError("IMAGE_PROVIDER_START_NOT_RECORDED", 502);
            }

            throwIfQueueAborted(queueSignal);
            providerSucceeded = true;
            if (online) {
                const extension = IMAGE_TYPES[generated?.mimeType];

                if (
                    !Buffer.isBuffer(generated?.buffer) ||
                    generated.buffer.length < 1 ||
                    !extension ||
                    generated.extension !== extension
                ) {
                    throw makeError("IMAGE_GENERATION_OUTPUT_INVALID", 502);
                }

                const attachmentId = require("crypto").randomUUID();
                const imageIdentity = {
                    userId,
                    chatId,
                    attachmentId,
                    mimeType: generated.mimeType
                };

                // Register rollback before upload to cover uncertain upload outcomes.
                attachmentRollback = () => imageObjectStorage.deleteImage(imageIdentity);

                const uploaded = await imageObjectStorage.putImage({
                    ...imageIdentity,
                    body: generated.buffer
                });
                throwIfQueueAborted(queueSignal);

                if (
                    uploaded?.size !== generated.buffer.length ||
                    uploaded?.mimeType !== generated.mimeType ||
                    uploaded?.extension !== extension
                ) {
                    throw makeError("IMAGE_OBJECT_UPLOAD_RESULT_INVALID", 502);
                }

                storedAttachment = {
                    id: attachmentId,
                    name: "generated-image-" + attachmentId + "." + extension,
                    mimeType: generated.mimeType,
                    size: generated.buffer.length,
                    kind: "image"
                };
            } else {
                const staged = await createStagingUpload({
                    attachmentsDirectory: storagePaths.attachmentsDirectory,
                    chatId,
                    image: generated
                });
                stagingDirectory = staged.stagingDirectory;

                const committed = await dependencies.commitChatAttachments(
                    staged.upload,
                    storagePaths.attachmentsDirectory,
                    chatId
                );

                if (typeof committed?.rollback === "function") {
                    attachmentRollback = committed.rollback;
                }

                if (
                    !Array.isArray(committed?.attachments) ||
                    committed.attachments.length !== 1 ||
                    typeof committed.rollback !== "function"
                ) {
                    throw makeError("IMAGE_ATTACHMENT_COMMIT_RESULT_INVALID", 500);
                }

                storedAttachment = committed.attachments[0];
            }

            await stopRecoveryLeaseHeartbeat();
            if (recoveryLeaseLost) {
                throw makeError("IMAGE_REQUEST_RECOVERY_LEASE_LOST", 409);
            }

            await requestStore.advanceImageGenerationRequest({
                ...requestOptions,
                ...(recoveryLeaseToken ? { leaseToken: recoveryLeaseToken } : {}),
                expectedPhase: "PROVIDER_STARTED",
                nextPhase: "IMAGE_STAGED",
                patch: { attachment: storedAttachment }
            });

            throwIfQueueAborted(queueSignal);
            const completion = await dependencies.withChatStorageLock(
                userId,
                async () => {
                    originalChats = await dependencies.loadUserChats();
                    originalChatHistory = await dependencies.loadChatHistory(chatId);
                    originalGeneralHistory = await dependencies.loadUserHistory(userId);

                    if (
                        !Array.isArray(originalChats) ||
                        !Array.isArray(originalChatHistory) ||
                        !Array.isArray(originalGeneralHistory)
                    ) {
                        throw makeError("IMAGE_CHAT_STORAGE_INVALID", 500);
                    }

                    const chats = JSON.parse(JSON.stringify(originalChats));
                    const currentChat = chats.find(item => item?.id === chatId);
                    if (!currentChat) throw makeError("CHAT_NOT_FOUND", 404);

                    const now = new Date().toISOString();
                    if (currentChat.title === "Նոր զրույց") {
                        currentChat.title = prompt.replace(/\s+/g, " ").slice(0, 100) || "Նոր զրույց";
                    }
                    currentChat.updatedAt = now;

                    const assistantMessageId = crypto.randomUUID();
                    assistantMessage = {
                        id: assistantMessageId,
                        role: "assistant",
                        text: "",
                        attachments: [storedAttachment]
                    };
                    const userMessage = { role: "user", text: prompt };
                    const updatedHistory = [
                        ...originalChatHistory,
                        userMessage,
                        assistantMessage
                    ];

                    try {
                        chatSaveStarted = true;
                        await dependencies.saveChatState(
                            userId,
                            chatId,
                            updatedHistory,
                            chats,
                            updatedHistory
                        );

                        await requestStore.advanceImageGenerationRequest({
                            ...requestOptions,
                            expectedPhase: "IMAGE_STAGED",
                            nextPhase: "CHAT_SAVED",
                            patch: { assistantMessageId }
                        });

                        const commitResult = await dependencies.commitUsageBatch({
                            ...quotaContext,
                            reservationIds: quotaReservationIds
                        });
                        if (
                            commitResult?.committed !== true &&
                            commitResult?.reason !== "ALREADY_COMMITTED"
                        ) {
                            throw makeError("IMAGE_GENERATION_QUOTA_COMMIT_FAILED", 503);
                        }
                        quotaCommitted = true;

                        await requestStore.advanceImageGenerationRequest({
                            ...requestOptions,
                            expectedPhase: "CHAT_SAVED",
                            nextPhase: "QUOTA_COMMITTED"
                        });
                        const completedRecord = await requestStore.advanceImageGenerationRequest({
                            ...requestOptions,
                            expectedPhase: "QUOTA_COMMITTED",
                            nextPhase: "COMPLETED"
                        });

                        return {
                            assistantMessage,
                            completed: completedRecord
                        };
                    } catch (error) {
                        if (!quotaCommitted && chatSaveStarted) {
                            try {
                                await dependencies.saveChatState(
                                    userId,
                                    chatId,
                                    originalChatHistory,
                                    originalChats,
                                    originalGeneralHistory
                                );
                            } catch (restoreError) {
                                error.imageChatRestoreFailed = true;
                                console.error(
                                    "ZENIX IMAGE CHAT RESTORE ERROR:",
                                    safeErrorCode(restoreError)
                                );
                            }
                        }
                        throw error;
                    }
                }
            );

            attachmentRollback = null;
            return sendJson(res, 201, {
                success: true,
                reused: false,
                requestId,
                reply: "",
                assistantMessage: completion.assistantMessage,
                attachments: [storedAttachment],
                downloadUrl: "/api/chats/" + chatId + "/attachments/" + storedAttachment.id,
                status: completion.completed.status
            });
        } catch (error) {
            const errorCode = safeErrorCode(error);
            let cleanupFailed = error?.imageChatRestoreFailed === true;

            if (!quotaCommitted && typeof attachmentRollback === "function") {
                try {
                    await attachmentRollback();
                } catch (rollbackError) {
                    cleanupFailed = true;
                    console.error(
                        "ZENIX IMAGE ATTACHMENT ROLLBACK ERROR:",
                        safeErrorCode(rollbackError)
                    );
                }
            }

            const safeToReleaseQuota =
                quotaReservationIds.length > 0 &&
                !quotaCommitted &&
                (!providerStarted || providerOutcomeKnownFailed);

            if (safeToReleaseQuota) {
                try {
                    await dependencies.releaseUsageBatch({
                        ...createQuotaContext(),
                        reservationIds: quotaReservationIds
                    });
                } catch (releaseError) {
                    cleanupFailed = true;
                    console.error(
                        "ZENIX IMAGE QUOTA RELEASE ERROR:",
                        safeErrorCode(releaseError)
                    );
                }
            }

            if (requestClaimed) {
                try {
                    await requestStore.failImageGenerationRequest({
                        ...requestOptions,
                        ...(recoveryLeaseToken ? { leaseToken: recoveryLeaseToken } : {}),
                        errorCode: cleanupFailed
                            ? "IMAGE_GENERATION_CLEANUP_REQUIRED"
                            : errorCode,
                        providerOutcomeKnownFailed:
                            !providerStarted || providerOutcomeKnownFailed
                    });
                } catch (journalError) {
                    console.error(
                        "ZENIX IMAGE REQUEST JOURNAL ERROR:",
                        safeErrorCode(journalError)
                    );
                }
            }

            if (stagingDirectory) {
                await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
            }

            const configurationErrors = new Set([
                "GEMINI_API_KEY_MISSING",
                "IMAGE_GENERATION_SERVICE_UNAVAILABLE",
                "IMAGE_GENERATION_STORAGE_NOT_CONFIGURED"
            ]);
            const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
                ? error.status
                : errorCode === "USAGE_LIMIT_EXCEEDED"
                    ? 429
                    : errorCode === "IMAGE_REQUEST_IDEMPOTENCY_CONFLICT"
                        ? 409
                        : cleanupFailed || configurationErrors.has(errorCode)
                            ? 503
                            : 500;

            console.error("ZENIX IMAGE GENERATION ERROR:", errorCode);
            return sendJson(res, status, {
                success: false,
                error: errorCode,
                resetAt: typeof error?.resetAt === "string" && Number.isFinite(Date.parse(error.resetAt))
                    ? new Date(error.resetAt).toISOString()
                    : undefined,
                requestId: UUID_PATTERN.test(requestId || "") ? requestId : undefined,
                recoveryRequired: providerStarted && !providerOutcomeKnownFailed || cleanupFailed
            });
        } finally {
            await stopRecoveryLeaseHeartbeat().catch(() => {});

            if (recoveryLeaseToken && typeof requestStore.releaseImageGenerationRecoveryLease === "function") {
                try {
                    await requestStore.releaseImageGenerationRecoveryLease({
                        ...requestOptions,
                        leaseToken: recoveryLeaseToken
                    });
                } catch (releaseError) {
                    console.error(
                        "ZENIX IMAGE RECOVERY LEASE RELEASE ERROR:",
                        safeErrorCode(releaseError)
                    );
                }
            }

            if (stagingDirectory) {
                await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
            }
        }
    };
}

module.exports = {
    createImageGenerationRoute,
    createStagingUpload
};
