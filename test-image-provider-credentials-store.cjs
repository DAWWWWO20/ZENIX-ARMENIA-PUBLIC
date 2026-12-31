"use strict";

const assert = require("node:assert/strict");
const {
    CREDENTIAL_FILE_PATH,
    createImageProviderCredentialStore
} = require("./image-provider-credentials-store");

const SECRET = "test-only-encryption-secret-at-least-32-bytes";
const USER_1 = "USER_001";
const USER_2 = "USER_002";

function createFixture() {
    const database = new Map();
    const store = createImageProviderCredentialStore({
        encryptionSecret: SECRET,
        async withUserTransaction(userId, callback) {
            assert.match(userId, /^USER_\d{3,}$/);
            return callback();
        },
        async loadRecord({ userId, relativePath }) {
            assert.equal(relativePath, CREDENTIAL_FILE_PATH);
            return database.get(userId) || null;
        },
        async saveRecord({ userId, relativePath, record }) {
            assert.equal(relativePath, CREDENTIAL_FILE_PATH);
            database.set(userId, JSON.parse(JSON.stringify(record)));
            return true;
        }
    });
    return { store, database };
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
            console.error("FAIL:", name, error?.code || error?.message || error);
        }
    }

    await test("Cloudflare credentials are encrypted and round-trip for one user", async () => {
        const { store, database } = createFixture();
        const credentials = {
            accountId: "a".repeat(32),
            apiToken: "cloudflare-secret-token-001"
        };
        await store.setProviderCredentials(USER_1, "cloudflare_flux", credentials);
        assert.deepEqual(await store.getProviderCredentials(USER_1, "cloudflare_flux"), credentials);
        const serialized = JSON.stringify(database.get(USER_1));
        assert.equal(serialized.includes(credentials.apiToken), false);
        assert.equal(serialized.includes(credentials.accountId), false);
    });

    await test("AI Horde credentials are encrypted and round-trip", async () => {
        const { store, database } = createFixture();
        const credentials = { apiKey: "aihorde-personal-key-001" };
        await store.setProviderCredentials(USER_1, "ai_horde", credentials);
        assert.deepEqual(await store.getProviderCredentials(USER_1, "ai_horde"), credentials);
        assert.equal(JSON.stringify(database.get(USER_1)).includes(credentials.apiKey), false);
    });

    await test("Pollinations accepts a user secret key and encrypts it", async () => {
        const { store, database } = createFixture();
        const credentials = { apiKey: "sk_personal_pollinations_key_001" };
        await store.setProviderCredentials(USER_1, "pollinations", credentials);
        assert.deepEqual(await store.getProviderCredentials(USER_1, "pollinations"), credentials);
        assert.equal(JSON.stringify(database.get(USER_1)).includes(credentials.apiKey), false);
    });

    await test("two users cannot read or overwrite each other's provider credentials", async () => {
        const { store, database } = createFixture();
        await store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "horde-user-one-key" });
        await store.setProviderCredentials(USER_2, "ai_horde", { apiKey: "horde-user-two-key" });
        assert.deepEqual(await store.getProviderCredentials(USER_1, "ai_horde"), { apiKey: "horde-user-one-key" });
        assert.deepEqual(await store.getProviderCredentials(USER_2, "ai_horde"), { apiKey: "horde-user-two-key" });
        assert.notDeepEqual(database.get(USER_1), database.get(USER_2));
    });

    await test("one user's ciphertext cannot be decrypted under another user's identity", async () => {
        const { store, database } = createFixture();
        await store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "horde-user-one-key" });
        database.set(USER_2, database.get(USER_1));
        await assert.rejects(
            store.getProviderCredentials(USER_2, "ai_horde"),
            error => error.code === "IMAGE_PROVIDER_CREDENTIAL_DECRYPT_FAILED"
        );
    });

    await test("credential status reveals no API key or account token", async () => {
        const { store } = createFixture();
        await store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "horde-status-secret-001" });
        const statuses = await store.getProviderCredentialStatuses(USER_1);
        const serialized = JSON.stringify(statuses);
        assert.equal(serialized.includes("horde-status-secret-001"), false);
        assert.equal(statuses.find(item => item.providerId === "ai_horde").configured, true);
        assert.equal(statuses.find(item => item.providerId === "pollinations").configured, false);
    });

    await test("deleting one provider does not affect other provider credentials", async () => {
        const { store } = createFixture();
        await store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "horde-personal-key-001" });
        await store.setProviderCredentials(USER_1, "pollinations", { apiKey: "sk_personal_pollinations_001" });
        const deleted = await store.deleteProviderCredentials(USER_1, "ai_horde");
        assert.equal(deleted.deleted, true);
        assert.equal(await store.getProviderCredentials(USER_1, "ai_horde"), null);
        assert.deepEqual(await store.getProviderCredentials(USER_1, "pollinations"), {
            apiKey: "sk_personal_pollinations_001"
        });
    });

    await test("invalid Cloudflare account ID is rejected", async () => {
        const { store } = createFixture();
        await assert.rejects(
            store.setProviderCredentials(USER_1, "cloudflare_flux", {
                accountId: "not-an-account-id",
                apiToken: "cloudflare-secret-token-001"
            }),
            error => error.code === "INVALID_IMAGE_PROVIDER_CREDENTIAL_ACCOUNT_ID"
        );
    });

    await test("shared anonymous AI Horde key is rejected", async () => {
        const { store } = createFixture();
        await assert.rejects(
            store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "0000000000" }),
            error => error.code === "AI_HORDE_PERSONAL_API_KEY_REQUIRED"
        );
    });

    await test("Pollinations publishable App Key is not accepted as a secret key", async () => {
        const { store } = createFixture();
        await assert.rejects(
            store.setProviderCredentials(USER_1, "pollinations", { apiKey: "pk_publishable_app_key" }),
            error => error.code === "POLLINATIONS_USER_SECRET_KEY_REQUIRED"
        );
    });

    await test("unknown credential fields and invalid users are rejected", async () => {
        const { store } = createFixture();
        await assert.rejects(
            store.setProviderCredentials(USER_1, "ai_horde", {
                apiKey: "horde-personal-key-001",
                extra: "must-not-be-stored"
            }),
            error => error.code === "INVALID_IMAGE_PROVIDER_CREDENTIAL_FIELDS"
        );
        await assert.rejects(
            store.getProviderCredentials("USER_1", "ai_horde"),
            error => error.code === "INVALID_IMAGE_PROVIDER_CREDENTIAL_USER"
        );
    });

    await test("tampering with ciphertext is detected", async () => {
        const { store, database } = createFixture();
        await store.setProviderCredentials(USER_1, "ai_horde", { apiKey: "horde-personal-key-001" });
        const record = database.get(USER_1);
        const ciphertext = Buffer.from(record.ciphertext, "base64");
        ciphertext[0] ^= 1;
        record.ciphertext = ciphertext.toString("base64");
        database.set(USER_1, record);
        await assert.rejects(
            store.getProviderCredentials(USER_1, "ai_horde"),
            error => error.code === "IMAGE_PROVIDER_CREDENTIAL_DECRYPT_FAILED"
        );
    });

    console.log(`RESULT: ${passed}/${passed + failed} PASS`);
    if (failed) process.exitCode = 1;
}

main().catch(error => {
    console.error("FATAL:", error?.code || error?.message || error);
    process.exitCode = 1;
});
