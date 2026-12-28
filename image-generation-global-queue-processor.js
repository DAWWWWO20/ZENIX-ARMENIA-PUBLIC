"use strict";

const USER_ID_PATTERN = /^USER_\d{3,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,100}$/;

const USER_PROVIDER_DAILY_LIMIT_ERROR_MAP = Object.freeze({
    IMAGE_WORKERS_AI_DAILY_ALLOCATION_EXHAUSTED: "cloudflare_workers_ai",
    CLOUDFLARE_IMAGE_DAILY_LIMIT_REACHED: "cloudflare_workers_ai"
});
const USER_PROVIDER_DAILY_LIMIT_ERRORS = new Set(
    Object.keys(USER_PROVIDER_DAILY_LIMIT_ERROR_MAP)
);

function makeError(code, status = 500) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function validateClaim(claim) {
    if (!claim || typeof claim !== "object" || Array.isArray(claim)) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_CLAIM_INVALID", 400);
    }

    if (
        typeof claim.userId !== "string" ||
        !USER_ID_PATTERN.test(claim.userId) ||
        typeof claim.requestId !== "string" ||
        !UUID_PATTERN.test(claim.requestId) ||
        typeof claim.chatId !== "string" ||
        !UUID_PATTERN.test(claim.chatId) ||
        typeof claim.leaseOwner !== "string" ||
        !UUID_PATTERN.test(claim.leaseOwner)
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_IDENTITY_INVALID", 400);
    }

    if (
        typeof claim.prompt !== "string" ||
        !claim.prompt.trim() ||
        claim.prompt.length > 4000
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_PROMPT_INVALID", 400);
    }

    if (
        !Number.isSafeInteger(claim.queueAttempt) ||
        claim.queueAttempt < 0 ||
        claim.queueAttempt > 1000000
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_ATTEMPT_INVALID", 400);
    }

    if (typeof claim.onProviderStart !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_PROVIDER_CALLBACK_REQUIRED", 400);
    }

    if (claim.signal !== undefined && (
        !claim.signal ||
        typeof claim.signal.aborted !== "boolean" ||
        typeof claim.signal.addEventListener !== "function"
    )) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_ABORT_SIGNAL_INVALID", 400);
    }

    return true;
}

function createCapturedResponse() {
    return {
        statusCode: null,
        body: undefined,
        sent: false,

        status(code) {
            if (
                this.sent ||
                !Number.isInteger(code) ||
                code < 100 ||
                code > 599
            ) {
                throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_RESPONSE_STATUS_INVALID");
            }

            this.statusCode = code;
            return this;
        },

        json(body) {
            if (this.sent) {
                throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_RESPONSE_ALREADY_SENT");
            }

            this.body = body;
            this.sent = true;
            return this;
        }
    };
}

function mapRouteResponse(response) {
    if (
        !response ||
        response.sent !== true ||
        !Number.isInteger(response.statusCode) ||
        response.statusCode < 100 ||
        response.statusCode > 599 ||
        !response.body ||
        typeof response.body !== "object" ||
        Array.isArray(response.body)
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_ROUTE_RESPONSE_INVALID");
    }

    const status = response.statusCode;
    const body = response.body;

    if (status >= 200 && status < 300 && body.success === true) {
        // A completed idempotent replay did not start a new provider.
        // The Worker must explicitly support this separate success case.
        if (body.reused === true) {
            return Object.freeze({
                success: true,
                alreadyCompleted: true
            });
        }

        return Object.freeze({ success: true });
    }

    const errorCode =
        typeof body.error === "string" &&
        ERROR_CODE_PATTERN.test(body.error)
            ? body.error
            : "IMAGE_GLOBAL_QUEUE_ROUTE_FAILED";

    if (
        status === 429 &&
        body.recoveryRequired !== true &&
        USER_PROVIDER_DAILY_LIMIT_ERRORS.has(errorCode)
    ) {
        return Object.freeze({
            dailyLimit: true,
            errorCode,
            dailyLimitProvider: USER_PROVIDER_DAILY_LIMIT_ERROR_MAP[errorCode]
        });
    }

    const recoveryRequired =
        body.recoveryRequired === true ||
        status === 202 ||
        body.status === "IN_PROGRESS" ||
        errorCode === "IMAGE_GENERATION_RECOVERY_REQUIRED";

    const providerOutcomeKnownFailed =
        !recoveryRequired &&
        status >= 400 &&
        status < 500 &&
        status !== 408;

    return Object.freeze({
        success: false,
        errorCode,
        providerOutcomeKnownFailed
    });
}

function createImageGenerationGlobalQueueProcessor(dependencies) {
    if (!dependencies || typeof dependencies !== "object" || Array.isArray(dependencies)) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_DEPENDENCIES_REQUIRED");
    }

    const imageGenerationRoute = dependencies.imageGenerationRoute;
    const runWithUserContext = dependencies.runWithUserContext;

    if (typeof imageGenerationRoute !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_ROUTE_REQUIRED");
    }

    if (typeof runWithUserContext !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROCESSOR_USER_CONTEXT_REQUIRED");
    }

    async function processClaimed(claim) {
        validateClaim(claim);

        const req = {
            user: {
                userId: claim.userId
            },
            body: {
                chatId: claim.chatId,
                requestId: claim.requestId,
                prompt: claim.prompt
            },
            zenixImageGenerationQueueAttempt: claim.queueAttempt,
            zenixImageGenerationQueueOnProviderStart: claim.onProviderStart,
            ...(claim.signal ? { zenixImageGenerationQueueSignal: claim.signal } : {})
        };

        const res = createCapturedResponse();

        await runWithUserContext(
            claim.userId,
            async () => imageGenerationRoute(req, res)
        );

        return mapRouteResponse(res);
    }

    return Object.freeze({ processClaimed });
}

module.exports = {
    createImageGenerationGlobalQueueProcessor,
    USER_PROVIDER_DAILY_LIMIT_ERRORS,
    USER_PROVIDER_DAILY_LIMIT_ERROR_MAP,
    validateClaim,
    mapRouteResponse
};