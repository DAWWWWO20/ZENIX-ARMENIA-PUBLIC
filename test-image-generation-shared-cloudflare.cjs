"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
    createUserImageGenerationServiceResolver
} = require("./image-generation-user-service-resolver");
const {
    createImageProviderRegistryEnvironment
} = require("./image-generation-service");
const {
    createImageProviderRegistry
} = require("./image-provider-registry");

const accountId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const apiToken = "test-cloudflare-token-123456";
const sharedCredentials = { accountId, apiToken };
const personalAccountId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const personalApiToken = "personal-cloudflare-token-123456";
const read = file => fs.readFileSync(path.join(__dirname, file), "utf8");

function setup(overrides = {}) {
    const calls = {
        credentialReads: 0,
        personalReads: 0,
        options: [],
        local: 0
    };
    const service = { generateImage: async () => ({ ok: true }) };
    const personalCredentials = overrides.personalCredentials || {};
    const aiHordeCredentials = overrides.aiHordeCredentials || {};

    const resolver = createUserImageGenerationServiceResolver({
        isOnlineEnvironment: () => overrides.online !== false,
        getCurrentUserId: () => overrides.currentUserId || "USER_001",

        getCredentialStore: () => ({
            getProviderCredentials: async (userId, providerId) => {
                calls.personalReads++;

                if (providerId === "cloudflare_flux") {
                    return personalCredentials[userId] || null;
                }

                if (providerId === "ai_horde") {
                    return aiHordeCredentials[userId] || null;
                }

                throw new Error("UNEXPECTED_PROVIDER_ID");
            }
        }),

        getCloudflareCredentials: () => {
            calls.credentialReads++;

            if (overrides.readError) {
                throw new Error("SECRET_READ_FAILED: private-render-secret");
            }

            return Object.prototype.hasOwnProperty.call(overrides, "credentials")
                ? overrides.credentials
                : sharedCredentials;
        },

        createService: options => {
            calls.options.push(options);
            return service;
        },

        getLocalService: () => {
            calls.local++;
            return service;
        }
    });

    return { resolver, calls, service };
}

test("Online image requests use shared Render credentials when personal credentials are absent", async () => {
    const { resolver, calls, service } = setup();

    assert.strictEqual(await resolver.getImageGenerationService("USER_001"), service);
    assert.equal(calls.credentialReads, 1);
    assert.deepEqual(calls.options, [{
        accountId,
        apiToken,
        userCredentialsOnly: true
    }]);
});

test("Different users keep independent identity checks while using shared credentials when needed", async () => {
    let currentUser = "USER_001";
    const options = [];
    const store = {
        getProviderCredentials: async () => null
    };

    const resolver = createUserImageGenerationServiceResolver({
        isOnlineEnvironment: () => true,
        getCurrentUserId: () => currentUser,
        getCredentialStore: () => store,
        getCloudflareCredentials: () => sharedCredentials,
        createService: value => {
            options.push(value);
            return { generateImage: async () => ({}) };
        },
        getLocalService: () => ({ generateImage: async () => ({}) })
    });

    await resolver.getImageGenerationService("USER_001");
    currentUser = "USER_002";
    await resolver.getImageGenerationService("USER_002");

    assert.equal(options.length, 2);
    assert.deepEqual(options[0], options[1]);
});

test("Personal Cloudflare credentials take priority over shared Render credentials", async () => {
    const { resolver, calls } = setup({
        personalCredentials: {
            USER_001: {
                accountId: personalAccountId,
                apiToken: personalApiToken
            }
        }
    });

    await resolver.getImageGenerationService("USER_001");

    assert.equal(calls.credentialReads, 0);
    assert.equal(calls.options[0].accountId, personalAccountId);
    assert.equal(calls.options[0].apiToken, personalApiToken);
    assert.equal(calls.options[0].userCredentialsOnly, true);
});

test("Missing shared credentials fail closed", async () => {
    const { resolver } = setup({ credentials: null });

    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_USER_CLOUDFLARE_CREDENTIALS_REQUIRED" &&
            error.status === 503
    );
});

test("Invalid shared Cloudflare credentials fail closed", async () => {
    const invalidValues = [
        { accountId: "invalid", apiToken },
        { accountId, apiToken: "short" },
        { accountId, apiToken: "bad\ntoken-123456" },
        { accountId, apiToken: " leading-space-token" },
        { accountId, apiToken: "trailing-space-token " },
        { accountId, apiToken: "x".repeat(4097) }
    ];

    for (const value of invalidValues) {
        const { resolver, calls } = setup({ credentials: value });

        await assert.rejects(
            resolver.getImageGenerationService("USER_001"),
            error => error.code === "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_INVALID" &&
                error.status === 503
        );

        assert.equal(calls.options.length, 0);
    }
});

test("Credential environment failures do not expose secret values", async () => {
    const { resolver } = setup({ readError: true });

    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_UNAVAILABLE" &&
            !String(error.message).includes("private-render-secret")
    );
});

test("Mismatched user context is rejected before credential access", async () => {
    const { resolver, calls } = setup({ currentUserId: "USER_002" });

    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_USER_CONTEXT_MISMATCH"
    );

    assert.equal(calls.personalReads, 0);
    assert.equal(calls.credentialReads, 0);
});

test("Local image service retains the existing local path", async () => {
    const { resolver, calls, service } = setup({
        online: false,
        readError: true
    });

    assert.strictEqual(await resolver.getImageGenerationService("USER_001"), service);
    assert.equal(calls.local, 1);
    assert.equal(calls.personalReads, 0);
    assert.equal(calls.credentialReads, 0);
});

test("Invalid user IDs are rejected", async () => {
    const { resolver, calls } = setup();

    await assert.rejects(
        resolver.getImageGenerationService("invalid"),
        error => error.code === "INVALID_IMAGE_GENERATION_USER"
    );

    assert.equal(calls.personalReads, 0);
    assert.equal(calls.credentialReads, 0);
});

test("Cloudflare-only mode disables every secondary and paid provider", () => {
    const env = createImageProviderRegistryEnvironment({
        env: {
            ZENIX_IMAGE_PROVIDER_CLOUDFLARE_ENABLED: "false",
            ZENIX_IMAGE_PROVIDER_AI_HORDE_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_GEMINI_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_FAL_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_REPLICATE_ENABLED: "true",
            ZENIX_IMAGE_PROVIDER_OPENAI_ENABLED: "true",
            ZENIX_IMAGE_PAID_PROVIDER_APPROVAL: "I_APPROVE_PAID_IMAGE_API_USAGE",
            ZENIX_AI_HORDE_API_KEY: "other-user-key"
        },
        accountId,
        apiToken,
        cloudflareOnly: true
    });

    const registry = createImageProviderRegistry({ env });

    assert.deepEqual(
        registry.getActiveProviders().map(provider => provider.id),
        ["cloudflare_flux"]
    );
    assert.equal(registry.selectNextFallback("cloudflare_flux", [], { status: 429 }), null);
    assert.equal(env.ZENIX_AI_HORDE_API_KEY, "");
    assert.equal(env.ZENIX_IMAGE_PAID_PROVIDER_APPROVAL, "");
});

test("Per-user credential store and authenticated API routes remain registered", () => {
    const server = read("server.js");

    assert.match(server, /createImageProviderCredentialStore/);
    assert.match(server, /createImageProviderCredentialsRoute/);
    assert.match(server, /imageProviderCredentialStore/);
    assert.match(server, /imageProviderCredentialsRoute/);
    assert.match(server, /\/api\/image-provider-credentials/);
});

test("Server obtains shared Render Cloudflare credentials from environment variables", () => {
    const server = read("server.js");

    assert.match(server, /getCloudflareCredentials:\s*\(\)\s*=>/);
    assert.match(server, /process\.env\.CLOUDFLARE_ACCOUNT_ID/);
    assert.match(server, /process\.env\.CLOUDFLARE_API_TOKEN/);
});

test("Resolver reads per-user credentials before using shared Cloudflare fallback", () => {
    const resolver = read("image-generation-user-service-resolver.js");

    assert.match(resolver, /getCredentialStore/);
    assert.match(resolver, /getProviderCredentials\(userId,\s*"cloudflare_flux"\)/);
    assert.match(resolver, /getCloudflareCredentials/);
    assert.match(resolver, /userCredentialsOnly:\s*true/);
});
