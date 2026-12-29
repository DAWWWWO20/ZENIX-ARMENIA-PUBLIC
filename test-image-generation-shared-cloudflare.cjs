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

const accountId = "a".repeat(32);
const apiToken = "test-cloudflare-token-123456";
const credentials = { accountId, apiToken };
const read = file => fs.readFileSync(path.join(__dirname, file), "utf8");

function setup(overrides = {}) {
    const calls = { credentialReads: 0, options: [], local: 0 };
    const service = { generateImage: async () => ({ ok: true }) };

    const resolver = createUserImageGenerationServiceResolver({
        isOnlineEnvironment: () => overrides.online !== false,
        getCurrentUserId: () => overrides.currentUserId || "USER_001",
        getCloudflareCredentials: () => {
            calls.credentialReads++;
            if (overrides.readError) throw new Error("SECRET_READ_FAILED");
            return Object.prototype.hasOwnProperty.call(overrides, "credentials")
                ? overrides.credentials
                : credentials;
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

test("Online image requests use the shared Cloudflare credentials", async () => {
    const { resolver, calls, service } = setup();
    assert.strictEqual(await resolver.getImageGenerationService("USER_001"), service);
    assert.equal(calls.credentialReads, 1);
    assert.deepEqual(calls.options, [{ accountId, apiToken, cloudflareOnly: true }]);
});

test("Different users retain independent identity checks but use shared credentials", async () => {
    let currentUser = "USER_001";
    const options = [];
    const resolver = createUserImageGenerationServiceResolver({
        isOnlineEnvironment: () => true,
        getCurrentUserId: () => currentUser,
        getCloudflareCredentials: () => credentials,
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

test("Missing shared credentials fail closed", async () => {
    const { resolver } = setup({ credentials: null });
    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_REQUIRED" &&
            error.status === 503
    );
});

test("Invalid shared credentials fail closed", async () => {
    for (const value of [
        { accountId: "invalid", apiToken },
        { accountId, apiToken: "short" },
        { accountId, apiToken: "bad\ntoken-123456" }
    ]) {
        const { resolver } = setup({ credentials: value });
        await assert.rejects(
            resolver.getImageGenerationService("USER_001"),
            error => error.code === "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_INVALID"
        );
    }
});

test("Credential environment failures do not expose secret values", async () => {
    const { resolver } = setup({ readError: true });
    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_CLOUDFLARE_CREDENTIALS_UNAVAILABLE"
    );
});

test("Mismatched user context is rejected before credential access", async () => {
    const { resolver, calls } = setup({ currentUserId: "USER_002" });
    await assert.rejects(
        resolver.getImageGenerationService("USER_001"),
        error => error.code === "IMAGE_GENERATION_USER_CONTEXT_MISMATCH"
    );
    assert.equal(calls.credentialReads, 0);
});

test("Local image service retains the existing local path", async () => {
    const { resolver, calls, service } = setup({ online: false, readError: true });
    assert.strictEqual(await resolver.getImageGenerationService("USER_001"), service);
    assert.equal(calls.local, 1);
    assert.equal(calls.credentialReads, 0);
});

test("Invalid user IDs are rejected", async () => {
    const { resolver } = setup();
    await assert.rejects(
        resolver.getImageGenerationService("invalid"),
        error => error.code === "INVALID_IMAGE_GENERATION_USER"
    );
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

test("Per-user Cloudflare credential UI and API are no longer exposed", () => {
    assert.doesNotMatch(read("index.html"), /cloudflareCredentialsForm|cloudflareAccountId|cloudflareApiToken/);
    assert.doesNotMatch(read("cods.js"), /api\/image-provider-credentials|cloudflareCredentialsForm/);
    assert.doesNotMatch(read("server.js"), /imageProviderCredentialStore|imageProviderCredentialsRoute|image-provider-credentials-route/);
    assert.doesNotMatch(read("style.css"), /zenix-cloudflare-settings-card/);
});

test("Server obtains the shared Cloudflare credentials from environment variables", () => {
    const server = read("server.js");
    assert.match(server, /getCloudflareCredentials:\s*\(\)\s*=>/);
    assert.match(server, /process\.env\.CLOUDFLARE_ACCOUNT_ID/);
    assert.match(server, /process\.env\.CLOUDFLARE_API_TOKEN/);
});

test("Resolver does not read per-user image provider credentials", () => {
    const resolver = read("image-generation-user-service-resolver.js");
    assert.doesNotMatch(resolver, /getCredentialStore|getProviderCredentials|ai_horde|pollinations/i);
    assert.match(resolver, /cloudflareOnly:\s*true/);
});