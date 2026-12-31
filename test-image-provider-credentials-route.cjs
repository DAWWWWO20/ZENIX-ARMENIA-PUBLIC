"use strict";

const assert = require("node:assert/strict");
const { createImageProviderCredentialsRoute } = require("./image-provider-credentials-route");

function responseHarness() {
    return {
        statusCode: null,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

function createHarness(options = {}) {
    const calls = [];
    const store = options.store || {
        async getProviderCredentialStatuses(userId) {
            calls.push(["status", userId]);
            return [
                { providerId: "cloudflare_flux", configured: true, updatedAt: "2026-12-24T00:00:00.000Z" },
                { providerId: "ai_horde", configured: false, updatedAt: null },
                { providerId: "pollinations", configured: false, updatedAt: null }
            ];
        },
        async setProviderCredentials(userId, providerId, credentials) {
            calls.push(["set", userId, providerId, credentials]);
            return { providerId, configured: true, updatedAt: "2026-12-24T00:00:00.000Z" };
        },
        async deleteProviderCredentials(userId, providerId) {
            calls.push(["delete", userId, providerId]);
            return { providerId, deleted: true };
        }
    };
    const route = createImageProviderCredentialsRoute({
        getCredentialStore: () => store,
        isOnlineEnvironment: () => options.online !== false
    });
    return { route, calls };
}

async function main() {
    let passed = 0;
    let failed = 0;
    async function test(name, callback) {
        try {
            await callback();
            passed++;
            console.log("PASS:", name);
        } catch (error) {
            failed++;
            console.error("FAIL:", name, error);
        }
    }

    await test("status uses only authenticated user identity", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.getStatus({ user: { userId: "USER_001" } }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(h.calls[0], ["status", "USER_001"]);
    });

    await test("status response contains only safe provider metadata", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.getStatus({ user: { userId: "USER_001" } }, res);
        const serialized = JSON.stringify(res.body);
        assert.equal(serialized.includes("apiKey"), false);
        assert.equal(serialized.includes("apiToken"), false);
        assert.equal(serialized.includes("secret"), false);
    });

    await test("credential update binds storage to authenticated user, not body userId", async () => {
        const h = createHarness();
        const res = responseHarness();
        const credentials = { apiKey: "personal-horde-key-123" };
        await h.route.setCredentials({
            user: { userId: "USER_002" },
            params: { providerId: "ai_horde" },
            body: { credentials }
        }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(h.calls[0], ["set", "USER_002", "ai_horde", credentials]);
        assert.equal(JSON.stringify(res.body).includes("personal-horde-key-123"), false);
    });

    await test("extra body identity fields are rejected", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.setCredentials({
            user: { userId: "USER_001" },
            params: { providerId: "ai_horde" },
            body: { userId: "USER_002", credentials: { apiKey: "personal-horde-key-123" } }
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(h.calls.length, 0);
    });

    await test("invalid authenticated user is rejected", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.getStatus({ user: { userId: "USER_1" } }, res);
        assert.equal(res.statusCode, 403);
        assert.equal(h.calls.length, 0);
    });

    await test("unknown provider is rejected before store access", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.setCredentials({
            user: { userId: "USER_001" },
            params: { providerId: "openai_images" },
            body: { credentials: { apiKey: "anything-valid-123" } }
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(h.calls.length, 0);
    });

    await test("credential validation errors are returned as safe 400 codes", async () => {
        const store = {
            async getProviderCredentialStatuses() { return []; },
            async setProviderCredentials() {
                const error = new Error("AI_HORDE_PERSONAL_API_KEY_REQUIRED");
                error.code = "AI_HORDE_PERSONAL_API_KEY_REQUIRED";
                throw error;
            },
            async deleteProviderCredentials() { return { deleted: false }; }
        };
        const h = createHarness({ store });
        const res = responseHarness();
        await h.route.setCredentials({
            user: { userId: "USER_001" },
            params: { providerId: "ai_horde" },
            body: { credentials: { apiKey: "0000000000" } }
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.error, "AI_HORDE_PERSONAL_API_KEY_REQUIRED");
    });

    await test("delete operation is scoped to authenticated user", async () => {
        const h = createHarness();
        const res = responseHarness();
        await h.route.deleteCredentials({
            user: { userId: "USER_003" },
            params: { providerId: "pollinations" }
        }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(h.calls[0], ["delete", "USER_003", "pollinations"]);
    });

    await test("local mode fails closed without Neon credential storage", async () => {
        const h = createHarness({ online: false });
        const res = responseHarness();
        await h.route.getStatus({ user: { userId: "USER_001" } }, res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.error, "IMAGE_PROVIDER_CREDENTIALS_ONLINE_REQUIRED");
    });

    await test("store backend failures do not expose internal error details", async () => {
        const store = {
            async getProviderCredentialStatuses() { throw new Error("DATABASE_SECRET_OR_SQL_DETAILS"); },
            async setProviderCredentials() { throw new Error("DATABASE_SECRET_OR_SQL_DETAILS"); },
            async deleteProviderCredentials() { throw new Error("DATABASE_SECRET_OR_SQL_DETAILS"); }
        };
        const h = createHarness({ store });
        const res = responseHarness();
        await h.route.getStatus({ user: { userId: "USER_001" } }, res);
        assert.equal(res.statusCode, 500);
        assert.equal(JSON.stringify(res.body).includes("DATABASE_SECRET"), false);
    });

    console.log(`RESULT: ${passed}/${passed + failed} PASS`);
    if (failed) process.exitCode = 1;
}

main().catch(error => {
    console.error("FATAL:", error);
    process.exitCode = 1;
});
