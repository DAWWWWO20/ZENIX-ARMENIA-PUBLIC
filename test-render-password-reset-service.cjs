"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createRenderPasswordResetService } = require("./render-password-reset-service");

function makeHarness() {
    const users = [
        {
            id: "USER_900",
            name: "Render Test User",
            email: "render-test@example.invalid",
            email_verification_status: "verified",
            password_salt: "a".repeat(32),
            password_hash: "b".repeat(128),
            auth_token_version: 0,
            password_reset_code_hash: null,
            password_reset_expires_at: null,
            password_reset_attempts: 0,
            password_reset_last_sent_at: null
        },
        {
            id: "USER_901",
            name: "Pending Test User",
            email: "pending-test@example.invalid",
            email_verification_status: "pending",
            password_salt: "c".repeat(32),
            password_hash: "d".repeat(128),
            auth_token_version: 0,
            password_reset_code_hash: null,
            password_reset_expires_at: null,
            password_reset_attempts: 0,
            password_reset_last_sent_at: null
        }
    ];
    const rateLimits = new Map();
    const sentEmails = [];

    async function runQuery(sql, params = []) {
        if (sql.includes("INSERT INTO public.zenix_password_reset_rate_limits")) {
            const [ipHash, windowMs, maxRequests] = params;
            const now = Date.now();
            let row = rateLimits.get(ipHash);
            if (!row || now - row.windowStartedAt >= windowMs) {
                row = { windowStartedAt: now, requestCount: 1 };
            } else {
                row.requestCount = Math.min(row.requestCount + 1, maxRequests + 1);
            }
            rateLimits.set(ipHash, row);
            return { rows: [{ request_count: row.requestCount }], rowCount: 1 };
        }
        if (sql.includes("DELETE FROM public.zenix_password_reset_rate_limits")) {
            return { rows: [], rowCount: 0 };
        }
        throw new Error("UNEXPECTED_POOL_QUERY:" + sql);
    }

    async function runClientQuery(sql, params = []) {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: null };
        }

        if (sql.includes("SELECT id, name, email, email_verification_status")) {
            const email = params[0];
            const user = users.find(item => item.email.trim().toLowerCase() === email);
            return { rows: user ? [{
                id: user.id,
                name: user.name,
                email: user.email,
                email_verification_status: user.email_verification_status,
                password_reset_last_sent_at: user.password_reset_last_sent_at
            }] : [], rowCount: user ? 1 : 0 };
        }

        if (sql.includes("SELECT id, password_reset_code_hash")) {
            const email = params[0];
            const user = users.find(item => item.email.trim().toLowerCase() === email);
            return { rows: user ? [{
                id: user.id,
                password_reset_code_hash: user.password_reset_code_hash,
                password_reset_expires_at: user.password_reset_expires_at,
                password_reset_attempts: user.password_reset_attempts,
                auth_token_version: user.auth_token_version
            }] : [], rowCount: user ? 1 : 0 };
        }

        if (sql.includes("SET password_reset_code_hash = $2")) {
            const [id, hash] = params;
            const user = users.find(item => item.id === id);
            user.password_reset_code_hash = hash;
            user.password_reset_expires_at = new Date(Date.now() + params[2]).toISOString();
            user.password_reset_attempts = 0;
            user.password_reset_last_sent_at = new Date().toISOString();
            return { rows: [], rowCount: 1 };
        }

        if (sql.includes("SET password_reset_code_hash = NULL")) {
            const [id, attempts] = params;
            const user = users.find(item => item.id === id);
            user.password_reset_code_hash = null;
            user.password_reset_expires_at = null;
            user.password_reset_attempts = attempts;
            return { rows: [], rowCount: 1 };
        }

        if (sql.includes("SET password_reset_attempts = $2")) {
            const [id, attempts, maxAttempts] = params;
            const user = users.find(item => item.id === id);
            user.password_reset_attempts = attempts;
            if (attempts >= maxAttempts) {
                user.password_reset_code_hash = null;
                user.password_reset_expires_at = null;
            }
            return { rows: [], rowCount: 1 };
        }

        if (sql.includes("SET password_salt = $2")) {
            const [id, salt, hash, expectedVersion] = params;
            const user = users.find(item => item.id === id);
            if (!user || user.auth_token_version !== expectedVersion) {
                return { rows: [], rowCount: 0 };
            }
            user.password_salt = salt;
            user.password_hash = hash;
            user.auth_token_version += 1;
            user.password_reset_code_hash = null;
            user.password_reset_expires_at = null;
            user.password_reset_attempts = 0;
            user.password_reset_last_sent_at = null;
            return { rows: [], rowCount: 1 };
        }

        throw new Error("UNEXPECTED_CLIENT_QUERY:" + sql);
    }

    const dbPool = {
        query: runQuery,
        async connect() {
            return {
                query: runClientQuery,
                release() {}
            };
        }
    };

    const service = createRenderPasswordResetService({
        dbPool,
        authSecret: "TEST_ONLY_RENDER_AUTH_SECRET_LONGER_THAN_32_CHARS",
        hashPassword(password) {
            const salt = crypto.randomBytes(16).toString("hex");
            return {
                passwordSalt: salt,
                passwordHash: crypto.scryptSync(password, salt, 64).toString("hex")
            };
        },
        createPasswordResetEmail({ name, email, code }) {
            return { to: email, name, code, idempotencyKey: "test-reset-" + code };
        },
        async sendEmail(payload) {
            sentEmails.push(payload);
            return { id: "test-email-id" };
        }
    });

    return { service, users, rateLimits, sentEmails };
}

async function main() {
    const { service, users, rateLimits, sentEmails } = makeHarness();

    const request = await service.requestPasswordReset(
        " RENDER-TEST@example.invalid ",
        "203.0.113.10"
    );
    assert.equal(request.accepted, true);
    assert.equal(sentEmails.length, 1);
    assert.match(users[0].password_reset_code_hash, /^[a-f0-9]{64}$/);
    assert.ok(Date.parse(users[0].password_reset_expires_at) > Date.now());
    assert.equal(users[0].password_reset_attempts, 0);
    console.log("PASS: Neon reset record prepared and email sent once");

    await service.requestPasswordReset("render-test@example.invalid", "203.0.113.10");
    assert.equal(sentEmails.length, 1);
    console.log("PASS: Per-account resend cooldown enforced");

    const code = sentEmails[0].code;
    const wrong = await service.completePasswordReset({
        email: "render-test@example.invalid",
        code: "00000000" === code ? "00000001" : "00000000",
        newPassword: "New-Test-Password-123",
        clientIp: "203.0.113.11"
    });
    assert.equal(wrong.completed, false);
    assert.equal(users[0].password_reset_attempts, 1);
    console.log("PASS: Wrong code increments attempt count");

    const completed = await service.completePasswordReset({
        email: "render-test@example.invalid",
        code,
        newPassword: "New-Test-Password-123",
        clientIp: "203.0.113.12"
    });
    assert.equal(completed.completed, true);
    assert.equal(users[0].auth_token_version, 1);
    assert.equal(users[0].password_reset_code_hash, null);
    assert.equal(users[0].password_reset_expires_at, null);
    assert.equal(users[0].password_reset_attempts, 0);
    assert.equal(users[0].password_reset_last_sent_at, null);
    assert.notEqual(users[0].password_hash, "b".repeat(128));
    console.log("PASS: Password changed, reset code consumed, auth token version incremented");

    await service.requestPasswordReset("missing@example.invalid", "203.0.113.13");
    await service.requestPasswordReset("pending-test@example.invalid", "203.0.113.14");
    assert.equal(sentEmails.length, 1);
    console.log("PASS: Unknown and pending users do not receive reset emails");

    let lastAllowed;
    for (let i = 0; i < 11; i++) {
        lastAllowed = await service.consumeIpRateLimit("198.51.100.77");
    }
    assert.equal(lastAllowed, false);
    assert.equal(rateLimits.size >= 1, true);
    console.log("PASS: Per-IP rolling rate limit blocks request 11");

    console.log("\nRENDER PASSWORD RESET SERVICE TESTS PASSED");
}

main().catch(error => {
    console.error("RENDER PASSWORD RESET SERVICE TESTS FAILED");
    console.error(error.stack || error);
    process.exitCode = 1;
});
