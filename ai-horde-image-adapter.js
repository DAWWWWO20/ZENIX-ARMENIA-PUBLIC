"use strict";

const DEFAULT_BASE_URL = "https://aihorde.net/api";
const DEFAULT_CLIENT_AGENT = "ZENIX-NOVA:1.0.0:zenixnova.devs.surf";
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_POLL_INTERVAL_MS = 1200;
const DEFAULT_MAX_WAIT_MS = 5 * 60 * 1000;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_REQUEST_LIFETIME_MS = 20 * 60 * 1000;
const USER_AGENT_HEADER = "Client-Agent";
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function makeError(code, status, extra = {}) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    Object.assign(error, extra);
    return error;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function abortReason(signal) {
    const reason = signal?.reason;
    if (reason instanceof Error && typeof reason.code === "string" &&
        /^[A-Z0-9_]{1,100}$/.test(reason.code)) return reason;
    return makeError("AI_HORDE_REQUEST_ABORTED", 409);
}

function throwIfAborted(signal) {
    if (signal?.aborted) throw abortReason(signal);
}

function createTimeoutSignal(signal, timeoutMs) {
    if (signal !== undefined && signal !== null && (
        typeof signal.aborted !== "boolean" ||
        typeof signal.addEventListener !== "function"
    )) {
        throw makeError("AI_HORDE_ABORT_SIGNAL_INVALID", 400);
    }
    throwIfAborted(signal);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

async function awaitWithAbort(promise, signal) {
    if (!signal) return promise;
    throwIfAborted(signal);
    let onAbort;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                onAbort = () => reject(abortReason(signal));
                signal.addEventListener("abort", onAbort, { once: true });
            })
        ]);
    } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
    }
}

function normalizeBaseUrl(value) {
    const raw = typeof value === "string" && value.trim()
        ? value.trim()
        : DEFAULT_BASE_URL;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw makeError("AI_HORDE_INVALID_BASE_URL", 500);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw makeError("AI_HORDE_INVALID_BASE_URL", 500);
    }
    return parsed.toString().replace(/\/$/, "");
}

function detectImageFormat(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        return { mimeType: "image/png", extension: "png" };
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return { mimeType: "image/jpeg", extension: "jpg" };
    }
    if (buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP") {
        return { mimeType: "image/webp", extension: "webp" };
    }
    return null;
}

function isBase64Payload(value) {
    if (!value || value.length % 4 !== 0) return false;
    let padding = 0;
    if (value.endsWith("==")) padding = 2;
    else if (value.endsWith("=")) padding = 1;

    const contentEnd = value.length - padding;
    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index);
        const valid =
            (code >= 65 && code <= 90) ||
            (code >= 97 && code <= 122) ||
            (code >= 48 && code <= 57) ||
            code === 43 || code === 47;
        if (index < contentEnd && !valid) return false;
        if (index >= contentEnd && code !== 61) return false;
    }
    return true;
}

function decodeHordeImage(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw makeError("AI_HORDE_IMAGE_MISSING", 502);
    }

    const normalized = value.trim();
    const maximumEncodedLength = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64;
    if (normalized.length > maximumEncodedLength) {
        throw makeError("AI_HORDE_IMAGE_SIZE_INVALID", 502);
    }
    if (/^https?:\/\//i.test(normalized)) {
        // Do not fetch provider-returned URLs: that would introduce an SSRF surface.
        // The adapter requests inline image data (r2:false) and fails closed otherwise.
        throw makeError("AI_HORDE_IMAGE_URL_UNSUPPORTED", 502);
    }

    let base64 = normalized;
    let declaredMimeType = null;
    if (normalized.startsWith("data:")) {
        const comma = normalized.indexOf(",");
        if (comma < 0 || comma > 64) {
            throw makeError("AI_HORDE_IMAGE_BASE64_INVALID", 502);
        }
        const prefix = normalized.slice(0, comma).toLowerCase();
        if (prefix !== "data:image/png;base64" &&
            prefix !== "data:image/jpeg;base64" &&
            prefix !== "data:image/webp;base64") {
            throw makeError("AI_HORDE_IMAGE_FORMAT_INVALID", 502);
        }
        declaredMimeType = prefix.slice(5, prefix.indexOf(";"));
        base64 = normalized.slice(comma + 1);
    }
    if (!isBase64Payload(base64)) {
        throw makeError("AI_HORDE_IMAGE_BASE64_INVALID", 502);
    }

    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
        throw makeError("AI_HORDE_IMAGE_SIZE_INVALID", 502);
    }

    const format = detectImageFormat(buffer);
    if (!format || (declaredMimeType && declaredMimeType !== format.mimeType)) {
        throw makeError("AI_HORDE_IMAGE_FORMAT_INVALID", 502);
    }

    return { buffer, ...format };
}

function mapHordeError(responseStatus, payload, stage) {
    const rc = typeof payload?.rc === "string" ? payload.rc : "";
    // Prefer the API's return code over its generic HTTP status (for example,
    // KudosUpfront may be returned with HTTP 403 and is not an auth failure).
    if (rc === "InvalidAPIKey" || responseStatus === 401 || (responseStatus === 403 && !rc)) {
        return makeError("AI_HORDE_AUTH_FAILED", 403);
    }
    if (rc === "KudosUpfront" || rc === "SharedKeyEmpty") {
        return makeError("AI_HORDE_KUDOS_INSUFFICIENT", 422);
    }
    if (rc === "NoValidWorkers" || rc === "NoEligibleWorker") {
        return makeError("AI_HORDE_NO_VALID_WORKERS", 422);
    }
    if (rc === "TooManyPrompts" || responseStatus === 429) {
        return makeError("AI_HORDE_RATE_LIMITED", 429);
    }
    if (rc === "RequestExpired") {
        return makeError("AI_HORDE_REQUEST_EXPIRED", 422);
    }
    if (rc === "InvalidJobID" || rc === "RequestNotFound") {
        return makeError("AI_HORDE_REQUEST_NOT_FOUND", 422);
    }
    if (responseStatus >= 500) {
        return makeError("AI_HORDE_PROVIDER_UNAVAILABLE", 502);
    }
    if (responseStatus === 408) {
        return makeError(stage === "submit" ? "AI_HORDE_SUBMIT_OUTCOME_UNKNOWN" : "AI_HORDE_STATUS_UNAVAILABLE", 408);
    }
    return makeError("AI_HORDE_REQUEST_REJECTED", 422);
}

async function readJsonResponse(response, stage) {
    let payload;
    try {
        payload = await response.json();
    } catch {
        throw makeError(stage === "submit" ? "AI_HORDE_SUBMIT_RESPONSE_INVALID" : "AI_HORDE_STATUS_RESPONSE_INVALID", 502);
    }
    if (!response.ok || (payload && typeof payload.rc === "string")) {
        throw mapHordeError(Number(response.status), payload, stage);
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw makeError(stage === "submit" ? "AI_HORDE_SUBMIT_RESPONSE_INVALID" : "AI_HORDE_STATUS_RESPONSE_INVALID", 502);
    }
    return payload;
}

function createAiHordeImageAdapter(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("INVALID_AI_HORDE_ADAPTER_OPTIONS");
    }

    const apiKey = options.apiKey;
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.trim() === "0000000000") {
        throw makeError("AI_HORDE_PERSONAL_API_KEY_REQUIRED", 403);
    }

    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== "function") {
        throw makeError("AI_HORDE_FETCH_UNAVAILABLE", 503);
    }

    const baseUrl = normalizeBaseUrl(options.baseUrl);
    const clientAgent = typeof options.clientAgent === "string" && options.clientAgent.trim()
        ? options.clientAgent.trim()
        : DEFAULT_CLIENT_AGENT;
    const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs >= 1000 && options.timeoutMs <= 120000
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    // AI Horde's check endpoint is cached for one second. Never poll faster than that.
    const pollIntervalMs = Number.isSafeInteger(options.pollIntervalMs) && options.pollIntervalMs >= 1000 && options.pollIntervalMs <= 30000
        ? options.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;
    const maxWaitMs = Number.isSafeInteger(options.maxWaitMs) && options.maxWaitMs >= 1000 && options.maxWaitMs <= 20 * 60 * 1000
        ? options.maxWaitMs
        : DEFAULT_MAX_WAIT_MS;
    const sleepImpl = typeof options.sleepImpl === "function" ? options.sleepImpl : sleep;
    const nowImpl = typeof options.now === "function" ? options.now : Date.now;

    const authenticatedHeaders = Object.freeze({
        apikey: apiKey.trim(),
        [USER_AGENT_HEADER]: clientAgent,
        "Content-Type": "application/json",
        Accept: "application/json"
    });
    const publicHeaders = Object.freeze({
        [USER_AGENT_HEADER]: clientAgent,
        Accept: "application/json"
    });

    async function requestJson(url, init, stage, signal) {
        let response;
        try {
            response = await fetchImpl(url, {
                ...init,
                signal: createTimeoutSignal(signal, timeoutMs)
            });
        } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            if (error?.name === "TimeoutError" || error?.name === "AbortError") {
                throw makeError(stage === "submit" ? "AI_HORDE_SUBMIT_OUTCOME_UNKNOWN" : "AI_HORDE_STATUS_UNAVAILABLE", 408);
            }
            throw makeError(stage === "submit" ? "AI_HORDE_SUBMIT_OUTCOME_UNKNOWN" : "AI_HORDE_STATUS_UNAVAILABLE", 502);
        }
        try {
            return await readJsonResponse(response, stage);
        } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            throw error;
        }
    }

    function validatePrompt(prompt) {
        if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 2048) {
            throw makeError("INVALID_IMAGE_PROMPT", 400);
        }
        return prompt.trim();
    }

    async function submitImage(prompt, submitOptions = {}) {
        const signal = submitOptions?.signal;
        throwIfAborted(signal);
        const normalizedPrompt = validatePrompt(prompt);
        const submission = await requestJson(baseUrl + "/v2/generate/async", {
            method: "POST",
            headers: authenticatedHeaders,
            body: JSON.stringify({
                prompt: normalizedPrompt,
                params: {
                    width: 512,
                    height: 512,
                    steps: 20,
                    n: 1
                },
                nsfw: false,
                censor_nsfw: true,
                r2: false
            })
        }, "submit", signal);

        const requestId = typeof submission.id === "string" ? submission.id : "";
        if (!REQUEST_ID_PATTERN.test(requestId)) {
            // A missing ID after a successful POST is ambiguous: do not trigger fallback.
            throw makeError("AI_HORDE_SUBMIT_RESPONSE_INVALID", 502);
        }

        // Persist this timestamp together with requestId. Polling does not renew
        // AI Horde's request lifetime.
        const acceptedAt = nowImpl();
        return Object.freeze({ requestId, acceptedAt });
    }

    async function resumeImage(requestId, resumeOptions = {}) {
        if (typeof requestId !== "string" || !REQUEST_ID_PATTERN.test(requestId)) {
            throw makeError("AI_HORDE_REQUEST_ID_INVALID", 400);
        }
        if (!resumeOptions || typeof resumeOptions !== "object" || Array.isArray(resumeOptions)) {
            throw makeError("AI_HORDE_RESUME_OPTIONS_INVALID", 400);
        }

        throwIfAborted(resumeOptions.signal);
        const acceptedAt = resumeOptions.acceptedAt === undefined
            ? nowImpl()
            : resumeOptions.acceptedAt;
        if (!Number.isSafeInteger(acceptedAt) || acceptedAt <= 0 || acceptedAt > nowImpl() + 60000) {
            throw makeError("AI_HORDE_ACCEPTED_AT_INVALID", 400);
        }

        const startedAt = nowImpl();
        const hordeExpiryAt = acceptedAt + MAX_REQUEST_LIFETIME_MS;
        const deadline = Math.min(startedAt + maxWaitMs, hordeExpiryAt);
        if (deadline <= startedAt) {
            throw makeError("AI_HORDE_REQUEST_EXPIRED", 422, { requestId, acceptedAt });
        }

        let check;
        while (true) {
            if (nowImpl() >= deadline) {
                // The request may still exist on AI Horde. Keep the ID so a later
                // authenticated resume can continue without creating another job.
                throw makeError("AI_HORDE_WAIT_TIMEOUT", 408, { requestId, acceptedAt });
            }

            throwIfAborted(resumeOptions.signal);
            check = await requestJson(baseUrl + "/v2/generate/check/" + encodeURIComponent(requestId), {
                method: "GET",
                headers: publicHeaders
            }, "check", resumeOptions.signal);

            if (check.faulted === true) {
                throw makeError("AI_HORDE_GENERATION_FAULTED", 422, { requestId, acceptedAt });
            }
            if (check.done === true) break;
            if (check.done !== false) {
                throw makeError("AI_HORDE_STATUS_RESPONSE_INVALID", 502, { requestId, acceptedAt });
            }

            // is_possible is only a current snapshot. A false value means no
            // worker can serve it right now; it can become possible later.
            const remainingMs = deadline - nowImpl();
            if (remainingMs <= 0) {
                throw makeError("AI_HORDE_WAIT_TIMEOUT", 408, { requestId, acceptedAt });
            }
            await awaitWithAbort(
                Promise.resolve().then(() => sleepImpl(Math.min(pollIntervalMs, remainingMs))),
                resumeOptions.signal
            );
        }

        throwIfAborted(resumeOptions.signal);
        const status = await requestJson(baseUrl + "/v2/generate/status/" + encodeURIComponent(requestId), {
            method: "GET",
            headers: publicHeaders
        }, "status", resumeOptions.signal);

        if (status.faulted === true) {
            throw makeError("AI_HORDE_GENERATION_FAULTED", 422, { requestId, acceptedAt });
        }
        if (status.done !== true || !Array.isArray(status.generations) || status.generations.length < 1) {
            throw makeError("AI_HORDE_GENERATION_EMPTY", 422, { requestId, acceptedAt });
        }

        const generation = status.generations.find(item => item && item.censored !== true && item.state !== "faulted" && typeof item.img === "string");
        if (!generation) {
            throw makeError("AI_HORDE_GENERATION_EMPTY", 422, { requestId, acceptedAt });
        }

        const decoded = decodeHordeImage(generation.img);
        return Object.freeze({
            ...decoded,
            model: typeof generation.model === "string" && generation.model.trim()
                ? generation.model.trim().slice(0, 120)
                : "AI Horde community worker",
            requestId,
            acceptedAt
        });
    }

    async function generateImage(prompt, hooks = {}) {
        if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) {
            throw makeError("AI_HORDE_GENERATION_HOOKS_INVALID", 400);
        }
        if (hooks.onAccepted !== undefined && typeof hooks.onAccepted !== "function") {
            throw makeError("AI_HORDE_ACCEPTED_CALLBACK_INVALID", 400);
        }

        const accepted = await submitImage(prompt, { signal: hooks.signal });
        if (hooks.onAccepted) {
            try {
                await hooks.onAccepted(Object.freeze({
                    providerId: "ai_horde",
                    requestId: accepted.requestId,
                    acceptedAt: accepted.acceptedAt
                }));
            } catch {
                // The provider accepted the request. Never submit it again merely
                // because local journaling failed; expose the external ID for recovery.
                throw makeError("AI_HORDE_ACCEPTED_REQUEST_JOURNAL_FAILED", 503, {
                    requestId: accepted.requestId,
                    acceptedAt: accepted.acceptedAt
                });
            }
        }

        return resumeImage(accepted.requestId, {
            acceptedAt: accepted.acceptedAt,
            signal: hooks.signal
        });
    }

    return Object.freeze({ generateImage, submitImage, resumeImage });
}

module.exports = {
    createAiHordeImageAdapter,
    decodeHordeImage,
    detectImageFormat,
    DEFAULT_BASE_URL,
    DEFAULT_CLIENT_AGENT,
    DEFAULT_POLL_INTERVAL_MS,
    DEFAULT_MAX_WAIT_MS,
    MAX_REQUEST_LIFETIME_MS,
    MAX_IMAGE_BYTES
};
