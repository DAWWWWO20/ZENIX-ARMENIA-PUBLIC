"use strict";

const assert = require("node:assert/strict");
const { createUserImageGenerationServiceResolver } = require("./image-generation-user-service-resolver");
const { createImageProviderRegistry } = require("./image-provider-registry");
const { createImageProviderRegistryEnvironment } = require("./image-generation-service");

const USER_1 = "USER_001";
const USER_2 = "USER_002";
const ACCOUNT_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT_2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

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
            console.error("FAIL:", name, error?.code || error?.message || error);
        }
    }

    function fixture(options = {}) {
        let currentUserId = options.currentUserId ?? USER_1;
        const online = options.online !== false;
        const hordeCredentials = options.hordeCredentials || {};
        const credentials = options.credentials || {
            [USER_1]: { accountId: ACCOUNT_1, apiToken: "user-one-secret-token" },
            [USER_2]: { accountId: ACCOUNT_2, apiToken: "user-two-secret-token" }
        };
        const sharedCredentials = options.sharedCredentials ?? null;
        const created = [];
        let localCalls = 0;
        let storeCalls = 0;
        let sharedCalls = 0;

        const resolver = createUserImageGenerationServiceResolver({
            isOnlineEnvironment: () => online,
            getCurrentUserId: () => currentUserId,
            getCredentialStore: () => ({
                async getProviderCredentials(userId, providerId) {
                    storeCalls++;
                    if (providerId === "cloudflare_flux") return credentials[userId] || null;
                    if (providerId === "ai_horde") return hordeCredentials[userId] || null;
                    throw new Error("UNEXPECTED_PROVIDER_ID");
                }
            }),
            getCloudflareCredentials() {
                sharedCalls++;
                return sharedCredentials;
            },
            createService(options) {
                created.push(options);
                return { async generateImage() { return { buffer: Buffer.from("image") }; } };
            },
            getLocalService() {
                localCalls++;
                return { async generateImage() { return { buffer: Buffer.from("local") }; } };
            }
        });

        return {
            resolver,
            created,
            get localCalls() { return localCalls; },
            get storeCalls() { return storeCalls; },
            get sharedCalls() { return sharedCalls; },
            setCurrentUserId(value) { currentUserId = value; }
        };
    }

    await test("USER_001 receives only USER_001 Cloudflare credentials", async () => {
        const f = fixture();
        await f.resolver.getImageGenerationService(USER_1);
        assert.equal(f.created.length, 1);
        assert.deepEqual(f.created[0], {
            accountId: ACCOUNT_1,
            apiToken: "user-one-secret-token",
            userCredentialsOnly: true
        });
    });

    await test("USER_002 receives only USER_002 Cloudflare credentials", async () => {
        const f = fixture({ currentUserId: USER_2 });
        await f.resolver.getImageGenerationService(USER_2);
        assert.equal(f.created[0].accountId, ACCOUNT_2);
        assert.equal(f.created[0].apiToken, "user-two-secret-token");
    });

    await test("USER_001 receives only USER_001 AI Horde API key", async () => {
        const f = fixture({ hordeCredentials: {
            [USER_1]: { apiKey: "user-one-horde-secret" },
            [USER_2]: { apiKey: "user-two-horde-secret" }
        } });
        await f.resolver.getImageGenerationService(USER_1);
        assert.equal(f.created[0].aiHordeApiKey, "user-one-horde-secret");
    });

    await test("USER_002 receives only USER_002 AI Horde API key", async () => {
        const f = fixture({ currentUserId: USER_2, hordeCredentials: {
            [USER_1]: { apiKey: "user-one-horde-secret" },
            [USER_2]: { apiKey: "user-two-horde-secret" }
        } });
        await f.resolver.getImageGenerationService(USER_2);
        assert.equal(f.created[0].aiHordeApiKey, "user-two-horde-secret");
        assert.notEqual(f.created[0].aiHordeApiKey, "user-one-horde-secret");
    });

    await test("invalid AI Horde personal key fails closed before service creation", async () => {
        const f = fixture({ hordeCredentials: {
            [USER_1]: { apiKey: "0000000000" }
        } });
        await assert.rejects(
            f.resolver.getImageGenerationService(USER_1),
            { code: "IMAGE_GENERATION_USER_AI_HORDE_CREDENTIALS_INVALID" }
        );
        assert.equal(f.created.length, 0);
    });

    await test("consecutive users never reuse a cached service or credentials", async () => {
        const f = fixture();
        await f.resolver.getImageGenerationService(USER_1);
        f.setCurrentUserId(USER_2);
        await f.resolver.getImageGenerationService(USER_2);
        assert.equal(f.created.length, 2);
        assert.notEqual(f.created[0].apiToken, f.created[1].apiToken);
        assert.equal(f.created[0].accountId, ACCOUNT_1);
        assert.equal(f.created[1].accountId, ACCOUNT_2);
    });

    await test("missing personal credentials use shared Render credentials", async () => {
        const f = fixture({
            credentials: {},
            sharedCredentials: {
                accountId: "cccccccccccccccccccccccccccccccc",
                apiToken: "render-shared-secret-token"
            }
        });

        await f.resolver.getImageGenerationService(USER_1);

        assert.deepEqual(f.created[0], {
            accountId: "cccccccccccccccccccccccccccccccc",
            apiToken: "render-shared-secret-token",
            userCredentialsOnly: true
        });
        assert.equal(f.sharedCalls, 1);
    });

    await test("personal Cloudflare credentials take priority over shared Render credentials", async () => {
        const f = fixture({
            sharedCredentials: {
                accountId: "cccccccccccccccccccccccccccccccc",
                apiToken: "render-shared-secret-token"
            }
        });

        await f.resolver.getImageGenerationService(USER_1);

        assert.equal(f.created[0].accountId, ACCOUNT_1);
        assert.equal(f.created[0].apiToken, "user-one-secret-token");
        assert.equal(f.sharedCalls, 0);
    });

    await test("missing personal and shared credentials fail before service creation", async () => {
        const f = fixture({ credentials: {} });

        await assert.rejects(
            f.resolver.getImageGenerationService(USER_1),
            { code: "IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_REQUIRED" }
        );

        assert.equal(f.created.length, 0);
        assert.equal(f.sharedCalls, 1);
    });

    await test("invalid shared Render credentials fail closed", async () => {
        const f = fixture({
            credentials: {},
            sharedCredentials: {
                accountId: "invalid-account",
                apiToken: "render-shared-secret-token"
            }
        });

        await assert.rejects(
            f.resolver.getImageGenerationService(USER_1),
            { code: "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_INVALID" }
        );

        assert.equal(f.created.length, 0);
    });

    await test("authenticated user context mismatch is rejected before credential access", async () => {
        const f = fixture({ currentUserId: USER_2 });
        await assert.rejects(
            f.resolver.getImageGenerationService(USER_1),
            { code: "IMAGE_GENERATION_USER_CONTEXT_MISMATCH" }
        );
        assert.equal(f.storeCalls, 0);
        assert.equal(f.created.length, 0);
    });

    await test("invalid user identity is rejected", async () => {
        const f = fixture();
        await assert.rejects(
            f.resolver.getImageGenerationService("USER_001/../USER_002"),
            { code: "INVALID_IMAGE_GENERATION_USER" }
        );
        assert.equal(f.storeCalls, 0);
    });

    await test("local mode preserves the existing local singleton path", async () => {
        const f = fixture({ online: false });
        const service = await f.resolver.getImageGenerationService(USER_1);
        assert.equal(typeof service.generateImage, "function");
        assert.equal(f.localCalls, 1);
        assert.equal(f.storeCalls, 0);
        assert.equal(f.created.length, 0);
    });

    await test("invalid personal Cloudflare credentials fail closed without shared fallback", async () => {
        const f = fixture({
            credentials: {
                [USER_1]: { accountId: "not-an-account", apiToken: "secret-token-123" }
            },
            sharedCredentials: {
                accountId: "cccccccccccccccccccccccccccccccc",
                apiToken: "render-shared-secret-token"
            }
        });

        await assert.rejects(
            f.resolver.getImageGenerationService(USER_1),
            { code: "IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_INVALID" }
        );

        assert.equal(f.created.length, 0);
        assert.equal(f.sharedCalls, 0);
    });

    await test("user-scoped registry disables shared Pollinations and every paid provider", async () => {
        const sourceEnv = {
            CLOUDFLARE_ACCOUNT_ID: "shared-account-should-be-overridden",
            CLOUDFLARE_API_TOKEN: "shared-token-should-be-overridden",
            ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED: "true",
            ZENIX_IMAGE_PAID_PROVIDER_APPROVAL: "I_APPROVE_PAID_IMAGE_API_USAGE",
            ZENIX_IMAGE_PROVIDER_GEMINI_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_FAL_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_REPLICATE_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_OPENAI_ENABLED: "true",
            GEMINI_API_KEY: "dummy-gemini-key",
            FAL_KEY: "dummy-fal-key",
            REPLICATE_API_TOKEN: "dummy-replicate-token",
            OPENAI_API_KEY: "dummy-openai-key"
        };
        const env = createImageProviderRegistryEnvironment({
            env: sourceEnv,
            accountId: ACCOUNT_1,
            apiToken: "user-one-secret-token",
            userCredentialsOnly: true
        });
        const registry = createImageProviderRegistry({ env });
        const active = registry.getActiveProviders().map(item => item.id);
        assert.deepEqual(active, ["cloudflare_flux"]);
        assert.equal(sourceEnv.CLOUDFLARE_ACCOUNT_ID, "shared-account-should-be-overridden");
        assert.equal(sourceEnv.ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED, "true");
        assert.equal(env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT_1);
        assert.equal(env.CLOUDFLARE_API_TOKEN, "user-one-secret-token");
    });

    await test("non-user-scoped registry preserves existing provider flag behavior", async () => {
        const env = createImageProviderRegistryEnvironment({
            env: { ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED: "true" },
            accountId: ACCOUNT_1,
            apiToken: "user-one-secret-token",
            userCredentialsOnly: false
        });
        assert.equal(env.ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED, "true");
    });

    console.log(`RESULT: ${passed}/${passed + failed} PASS`);
    if (failed) process.exitCode = 1;
}

main().catch(error => {
    console.error("FATAL:", error?.code || error?.message || error);
    process.exitCode = 1;
});
