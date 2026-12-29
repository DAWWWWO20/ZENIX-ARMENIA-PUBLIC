"use strict";

const ALLOWED_ERRORS = new Set([
    "UNAUTHORIZED",
    "INVALID_REQUEST",
    "INVALID_JSON",
    "INVALID_RECIPIENT",
    "INVALID_SUBJECT",
    "INVALID_EMAIL_CONTENT",
    "INVALID_IDEMPOTENCY_KEY",
    "BRIDGE_BUSY",
    "GMAIL_DAILY_QUOTA_EXCEEDED",
    "EMAIL_SEND_FAILED"
]);

function createRenderGmailBridgeSender(options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const getConfig = options.getConfig || (() => ({
        url: process.env.ZENIX_GMAIL_BRIDGE_URL,
        secret: process.env.ZENIX_GMAIL_BRIDGE_SECRET
    }));
    const timeoutMs = options.timeoutMs || 20000;

    if (typeof fetchImpl !== "function") {
        throw new Error("GMAIL_BRIDGE_FETCH_UNAVAILABLE");
    }

    if (typeof getConfig !== "function") {
        throw new Error("GMAIL_BRIDGE_CONFIG_UNAVAILABLE");
    }

    return async function sendGmailBridgeEmail({
        to,
        subject,
        html,
        text,
        idempotencyKey
    } = {}) {
        const config = getConfig() || {};
        const rawUrl = typeof config.url === "string"
            ? config.url.trim()
            : "";
        const secret = typeof config.secret === "string"
            ? config.secret.trim()
            : "";

        if (!rawUrl) {
            throw new Error("GMAIL_BRIDGE_URL_NOT_CONFIGURED");
        }

        let endpoint;

        try {
            endpoint = new URL(rawUrl);
        } catch {
            throw new Error("GMAIL_BRIDGE_URL_INVALID");
        }

        if (
            endpoint.protocol !== "https:" ||
            endpoint.hostname !== "script.google.com" ||
            endpoint.username ||
            endpoint.password ||
            endpoint.search ||
            endpoint.hash ||
            !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint.pathname)
        ) {
            throw new Error("GMAIL_BRIDGE_URL_INVALID");
        }

        if (
            secret.length < 40 ||
            secret.length > 512 ||
            !/^[\x21-\x7E]+$/.test(secret)
        ) {
            throw new Error("GMAIL_BRIDGE_SECRET_INVALID");
        }

        if (
            typeof to !== "string" ||
            to.length > 320 ||
            !/^[^\s@,;<>]+@[^\s@]+\.[^\s@]+$/.test(to.trim())
        ) {
            throw new Error("INVALID_EMAIL_RECIPIENT");
        }

        if (
            typeof subject !== "string" ||
            !subject.trim() ||
            subject.length > 200 ||
            /[\r\n]/.test(subject)
        ) {
            throw new Error("INVALID_EMAIL_SUBJECT");
        }

        if (
            (html !== undefined && typeof html !== "string") ||
            (text !== undefined && typeof text !== "string")
        ) {
            throw new Error("INVALID_EMAIL_CONTENT");
        }

        const hasHtml = typeof html === "string" && html.length > 0;
        const hasText = typeof text === "string" && text.length > 0;

        if (
            (!hasHtml && !hasText) ||
            (hasHtml && html.length > 150000) ||
            (hasText && text.length > 150000)
        ) {
            throw new Error("INVALID_EMAIL_CONTENT");
        }

        if (
            typeof idempotencyKey !== "string" ||
            !/^[\x21-\x7E]{1,256}$/.test(idempotencyKey)
        ) {
            throw new Error("INVALID_EMAIL_IDEMPOTENCY_KEY");
        }

        const payload = {
            secret,
            to: to.trim(),
            subject: subject.trim(),
            text: hasText ? text : "",
            html: hasHtml ? html : "",
            idempotencyKey
        };

        const body = JSON.stringify(payload);

        if (Buffer.byteLength(body, "utf8") > 349000) {
            throw new Error("INVALID_EMAIL_CONTENT");
        }

        let response;

        try {
            response = await fetchImpl(endpoint.toString(), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json; charset=utf-8"
                },
                body,
                redirect: "follow",
                signal: AbortSignal.timeout(timeoutMs)
            });
        } catch (error) {
            if (
                error?.name === "TimeoutError" ||
                error?.name === "AbortError"
            ) {
                throw new Error("GMAIL_BRIDGE_TIMEOUT");
            }

            throw new Error("GMAIL_BRIDGE_NETWORK_ERROR");
        }

        if (!response || response.ok !== true) {
            const status = Number(response?.status) || 0;
            throw new Error(`GMAIL_BRIDGE_HTTP_${status}`);
        }

        let result;

        try {
            result = await response.json();
        } catch {
            throw new Error("GMAIL_BRIDGE_INVALID_RESPONSE");
        }

        if (result?.ok !== true) {
            const code = typeof result?.error === "string"
                ? result.error
                : "";

            if (ALLOWED_ERRORS.has(code)) {
                throw new Error(`GMAIL_BRIDGE_${code}`);
            }

            throw new Error("GMAIL_BRIDGE_SEND_FAILED");
        }

        if (
            typeof result.id !== "string" ||
            !result.id ||
            result.id.length > 200
        ) {
            throw new Error("GMAIL_BRIDGE_INVALID_RESPONSE");
        }

        return {
            id: result.id,
            duplicate: result.duplicate === true
        };
    };
}

module.exports = {
    createRenderGmailBridgeSender
};