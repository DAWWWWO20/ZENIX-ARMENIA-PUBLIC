"use strict";

const assert = require("node:assert/strict");
const {
    createRenderGmailBridgeSender
} = require("./render-gmail-bridge");

const URL =
    "https://script.google.com/macros/s/AKfycbyRFy9LSh22u1KmzZUX7ivJe8m45PXtCNoxdsFdtRs89TgI4dG7uyGMx0UkE-5yxpIm/exec";
const SECRET = "a".repeat(64);

function response(data, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => data
    };
}

async function expectError(promise, expected) {
    await assert.rejects(promise, error => {
        assert.equal(error.message, expected);
        return true;
    });
}

async function main() {
    let capturedUrl;
    let capturedOptions;

    const sender = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: SECRET }),
        fetchImpl: async (url, options) => {
            capturedUrl = url;
            capturedOptions = options;
            return response({
                ok: true,
                id: "bridge-test-id",
                duplicate: false
            });
        }
    });

    const result = await sender({
        to: "test@example.com",
        subject: "ZENIX test",
        text: "Plain text",
        html: "<p>HTML text</p>",
        idempotencyKey: "zenix-test-001"
    });

    assert.deepEqual(result, {
        id: "bridge-test-id",
        duplicate: false
    });
    assert.equal(capturedUrl, URL);
    assert.equal(capturedOptions.method, "POST");

    const sentPayload = JSON.parse(capturedOptions.body);
    assert.equal(sentPayload.secret, SECRET);
    assert.equal(sentPayload.to, "test@example.com");
    assert.equal(sentPayload.subject, "ZENIX test");
    assert.equal(sentPayload.text, "Plain text");
    assert.equal(sentPayload.html, "<p>HTML text</p>");
    assert.equal(sentPayload.idempotencyKey, "zenix-test-001");
    console.log("PASS: Bridge request and response");

    const duplicateSender = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: SECRET }),
        fetchImpl: async () => response({
            ok: true,
            id: "existing-id",
            duplicate: true
        })
    });

    const duplicate = await duplicateSender({
        to: "test@example.com",
        subject: "Duplicate test",
        text: "Test",
        idempotencyKey: "zenix-test-duplicate"
    });

    assert.equal(duplicate.duplicate, true);
    console.log("PASS: Idempotency duplicate response");

    const missingSecret = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: "" }),
        fetchImpl: async () => {
            throw new Error("Fetch must not run");
        }
    });

    await expectError(
        missingSecret({
            to: "test@example.com",
            subject: "Test",
            text: "Test",
            idempotencyKey: "missing-secret"
        }),
        "GMAIL_BRIDGE_SECRET_INVALID"
    );
    console.log("PASS: Missing secret rejected before network");

    const unsafeUrl = createRenderGmailBridgeSender({
        getConfig: () => ({
            url: "https://example.com/steal",
            secret: SECRET
        }),
        fetchImpl: async () => {
            throw new Error("Fetch must not run");
        }
    });

    await expectError(
        unsafeUrl({
            to: "test@example.com",
            subject: "Test",
            text: "Test",
            idempotencyKey: "unsafe-url"
        }),
        "GMAIL_BRIDGE_URL_INVALID"
    );
    console.log("PASS: Non-Google bridge URL rejected");

    const quotaSender = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: SECRET }),
        fetchImpl: async () => response({
            ok: false,
            error: "GMAIL_DAILY_QUOTA_EXCEEDED"
        })
    });

    await expectError(
        quotaSender({
            to: "test@example.com",
            subject: "Test",
            text: "Test",
            idempotencyKey: "quota-test"
        }),
        "GMAIL_BRIDGE_GMAIL_DAILY_QUOTA_EXCEEDED"
    );
    console.log("PASS: Gmail quota error handled");

    const invalidRecipient = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: SECRET }),
        fetchImpl: async () => {
            throw new Error("Fetch must not run");
        }
    });

    await expectError(
        invalidRecipient({
            to: "not-an-email",
            subject: "Test",
            text: "Test",
            idempotencyKey: "invalid-recipient"
        }),
        "INVALID_EMAIL_RECIPIENT"
    );
    console.log("PASS: Invalid recipient rejected before network");

    const httpFailure = createRenderGmailBridgeSender({
        getConfig: () => ({ url: URL, secret: SECRET }),
        fetchImpl: async () => response({}, 503)
    });

    await expectError(
        httpFailure({
            to: "test@example.com",
            subject: "Test",
            text: "Test",
            idempotencyKey: "http-failure"
        }),
        "GMAIL_BRIDGE_HTTP_503"
    );
    console.log("PASS: HTTP failure handled");

    console.log("ALL GMAIL BRIDGE TESTS PASSED");
}

main().catch(error => {
    console.error("TEST FAILED:", error);
    process.exitCode = 1;
});