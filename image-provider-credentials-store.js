"use strict";

const crypto = require("node:crypto");

const CREDENTIAL_FILE_PATH = "image-provider-credentials/v1.enc.json";
const STORE_VERSION = 1;
const ALGORITHM = "aes-256-gcm";
const USER_ID_PATTERN = /^USER_\d{3,}$/;
const PROVIDER_FIELDS = Object.freeze({
    cloudflare_flux: Object.freeze(["accountId", "apiToken"]),
    ai_horde: Object.freeze(["apiKey"]),
    pollinations: Object.freeze(["apiKey"])
});
const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDER_FIELDS));
const DERIVATION_SALT = Buffer.from(
    "ZENIX_IMAGE_PROVIDER_CREDENTIALS_SALT_V1",
    "utf8"
);

function makeError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateUserId(userId) {
    if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) {
        throw makeError("INVALID_IMAGE_PROVIDER_CREDENTIAL_USER");
    }
    return userId;
}

function validateProviderId(providerId) {
    if (!Object.prototype.hasOwnProperty.call(PROVIDER_FIELDS, providerId)) {
        throw makeError("UNSUPPORTED_IMAGE_PROVIDER_CREDENTIAL_PROVIDER");
    }
    return providerId;
}

function validateSecretValue(value, fieldName) {
    if (
        typeof value !== "string" ||
        value !== value.trim() ||
        value.length < 8 ||
        value.length > 4096 ||
        /[\u0000-\u001f\u007f]/.test(value)
    ) {
        throw makeError("INVALID_IMAGE_PROVIDER_CREDENTIAL_" + fieldName.toUpperCase());
    }
    return value;
}

function normalizeProviderCredentials(providerId, credentials) {
    validateProviderId(providerId);

    if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
        throw makeError("INVALID_IMAGE_PROVIDER_CREDENTIALS");
    }

    const expectedFields = PROVIDER_FIELDS[providerId];
    const actualFields = Object.keys(credentials).sort();
    const sortedExpected = [...expectedFields].sort();

    if (
        actualFields.length !== sortedExpected.length ||
        actualFields.some((field, index) => field !== sortedExpected[index])
    ) {
        throw makeError("INVALID_IMAGE_PROVIDER_CREDENTIAL_FIELDS");
    }

    const normalized = {};

    for (const field of expectedFields) {
        normalized[field] = validateSecretValue(credentials[field], field);
    }

    if (providerId === "cloudflare_flux" && !/^[a-f0-9]{32}$/i.test(normalized.accountId)) {
        throw makeError("INVALID_IMAGE_PROVIDER_CREDENTIAL_ACCOUNT_ID");
    }

    if (providerId === "ai_horde" && normalized.apiKey === "0000000000") {
        throw makeError("AI_HORDE_PERSONAL_API_KEY_REQUIRED");
    }

    if (providerId === "pollinations" && !normalized.apiKey.startsWith("sk_")) {
        throw makeError("POLLINATIONS_USER_SECRET_KEY_REQUIRED");
    }

    return Object.freeze(normalized);
}

function deriveEncryptionKey(secret, userId) {
    if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_ENCRYPTION_SECRET_REQUIRED");
    }

    validateUserId(userId);

    return Buffer.from(crypto.hkdfSync(
        "sha256",
        Buffer.from(secret, "utf8"),
        DERIVATION_SALT,
        Buffer.from("USER:" + userId, "utf8"),
        32
    ));
}

function makeAad(userId) {
    return Buffer.from(
        "ZENIX:IMAGE_PROVIDER_CREDENTIALS:V1:" + validateUserId(userId),
        "utf8"
    );
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function parseRecord(record) {
    if (record === null || record === undefined) return null;
    if (typeof record === "string") {
        try {
            return JSON.parse(record);
        } catch {
            throw makeError("IMAGE_PROVIDER_CREDENTIAL_RECORD_CORRUPT");
        }
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_RECORD_INVALID");
    }
    return record;
}

function isCanonicalBase64(value) {
    if (typeof value !== "string" || !value || value.length % 4 !== 0) return false;
    return Buffer.from(value, "base64").toString("base64") === value;
}

function decryptRecord(recordValue, userId, key) {
    const record = parseRecord(recordValue);
    if (!record) return { version: STORE_VERSION, userId, providers: {} };

    if (
        record.version !== STORE_VERSION ||
        record.algorithm !== ALGORITHM ||
        !isCanonicalBase64(record.iv) ||
        !isCanonicalBase64(record.tag) ||
        !isCanonicalBase64(record.ciphertext) ||
        Buffer.from(record.iv, "base64").length !== 12 ||
        Buffer.from(record.tag, "base64").length !== 16
    ) {
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_RECORD_INVALID");
    }

    try {
        const decipher = crypto.createDecipheriv(
            ALGORITHM,
            key,
            Buffer.from(record.iv, "base64")
        );
        decipher.setAAD(makeAad(userId));
        decipher.setAuthTag(Buffer.from(record.tag, "base64"));

        const plaintext = Buffer.concat([
            decipher.update(Buffer.from(record.ciphertext, "base64")),
            decipher.final()
        ]).toString("utf8");

        const payload = JSON.parse(plaintext);
        if (
            !payload ||
            typeof payload !== "object" ||
            Array.isArray(payload) ||
            payload.version !== STORE_VERSION ||
            payload.userId !== userId ||
            !payload.providers ||
            typeof payload.providers !== "object" ||
            Array.isArray(payload.providers)
        ) {
            throw makeError("IMAGE_PROVIDER_CREDENTIAL_PAYLOAD_INVALID");
        }

        const providerIds = Object.keys(payload.providers);
        if (providerIds.some(id => !PROVIDER_IDS.includes(id))) {
            throw makeError("IMAGE_PROVIDER_CREDENTIAL_PAYLOAD_INVALID");
        }

        const providers = {};
        for (const providerId of providerIds) {
            const entry = payload.providers[providerId];
            if (
                !entry ||
                typeof entry !== "object" ||
                Array.isArray(entry) ||
                typeof entry.updatedAt !== "string" ||
                !Number.isFinite(Date.parse(entry.updatedAt))
            ) {
                throw makeError("IMAGE_PROVIDER_CREDENTIAL_PAYLOAD_INVALID");
            }
            providers[providerId] = {
                credentials: normalizeProviderCredentials(providerId, entry.credentials),
                updatedAt: entry.updatedAt
            };
        }

        return { version: STORE_VERSION, userId, providers };
    } catch (error) {
        if (error?.code === "IMAGE_PROVIDER_CREDENTIAL_PAYLOAD_INVALID" ||
            error?.code === "INVALID_IMAGE_PROVIDER_CREDENTIALS" ||
            error?.code === "INVALID_IMAGE_PROVIDER_CREDENTIAL_FIELDS" ||
            error?.code === "INVALID_IMAGE_PROVIDER_CREDENTIAL_ACCOUNT_ID" ||
            error?.code === "AI_HORDE_PERSONAL_API_KEY_REQUIRED" ||
            error?.code === "POLLINATIONS_USER_SECRET_KEY_REQUIRED" ||
            String(error?.code || "").startsWith("INVALID_IMAGE_PROVIDER_CREDENTIAL_")) {
            throw error;
        }
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_DECRYPT_FAILED");
    }
}

function encryptRecord(payload, userId, key, now) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(makeAad(userId));

    const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
    const ciphertext = Buffer.concat([
        cipher.update(plaintext),
        cipher.final()
    ]);

    return Object.freeze({
        version: STORE_VERSION,
        algorithm: ALGORITHM,
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64"),
        updatedAt: now
    });
}

function createImageProviderCredentialStore(dependencies) {
    if (
        !dependencies ||
        typeof dependencies !== "object" ||
        typeof dependencies.withUserTransaction !== "function" ||
        typeof dependencies.loadRecord !== "function" ||
        typeof dependencies.saveRecord !== "function"
    ) {
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_STORE_DEPENDENCIES_REQUIRED");
    }

    if (
        typeof dependencies.encryptionSecret !== "string" ||
        Buffer.byteLength(dependencies.encryptionSecret, "utf8") < 32
    ) {
        throw makeError("IMAGE_PROVIDER_CREDENTIAL_ENCRYPTION_SECRET_REQUIRED");
    }

    async function withUser(userId, callback) {
        validateUserId(userId);
        return dependencies.withUserTransaction(userId, async () => callback());
    }

    async function readPayload(userId, key) {
        const stored = await dependencies.loadRecord({
            userId,
            relativePath: CREDENTIAL_FILE_PATH
        });
        return decryptRecord(stored, userId, key);
    }

    async function writePayload(userId, key, payload) {
        const now = new Date().toISOString();
        const encrypted = encryptRecord(payload, userId, key, now);
        await dependencies.saveRecord({
            userId,
            relativePath: CREDENTIAL_FILE_PATH,
            record: encrypted
        });
        return now;
    }

    async function getProviderCredentials(userId, providerId) {
        validateProviderId(providerId);
        return withUser(userId, async () => {
            const key = deriveEncryptionKey(dependencies.encryptionSecret, userId);
            const payload = await readPayload(userId, key);
            const entry = payload.providers[providerId];
            return entry ? clone(entry.credentials) : null;
        });
    }

    async function getAllProviderCredentials(userId) {
        return withUser(userId, async () => {
            const key = deriveEncryptionKey(dependencies.encryptionSecret, userId);
            const payload = await readPayload(userId, key);
            const result = {};
            for (const [providerId, entry] of Object.entries(payload.providers)) {
                result[providerId] = clone(entry.credentials);
            }
            return result;
        });
    }

    async function getProviderCredentialStatuses(userId) {
        return withUser(userId, async () => {
            const key = deriveEncryptionKey(dependencies.encryptionSecret, userId);
            const payload = await readPayload(userId, key);
            return PROVIDER_IDS.map(providerId => {
                const entry = payload.providers[providerId];
                return Object.freeze({
                    providerId,
                    configured: Boolean(entry),
                    updatedAt: entry ? entry.updatedAt : null
                });
            });
        });
    }

    async function setProviderCredentials(userId, providerId, credentials) {
        validateProviderId(providerId);
        const normalized = normalizeProviderCredentials(providerId, credentials);

        return withUser(userId, async () => {
            const key = deriveEncryptionKey(dependencies.encryptionSecret, userId);
            const payload = await readPayload(userId, key);
            payload.providers[providerId] = {
                credentials: clone(normalized),
                updatedAt: new Date().toISOString()
            };
            const updatedAt = await writePayload(userId, key, payload);
            return Object.freeze({ providerId, configured: true, updatedAt });
        });
    }

    async function deleteProviderCredentials(userId, providerId) {
        validateProviderId(providerId);
        return withUser(userId, async () => {
            const key = deriveEncryptionKey(dependencies.encryptionSecret, userId);
            const payload = await readPayload(userId, key);
            const existed = Object.prototype.hasOwnProperty.call(payload.providers, providerId);
            if (existed) {
                delete payload.providers[providerId];
                await writePayload(userId, key, payload);
            }
            return Object.freeze({ providerId, deleted: existed });
        });
    }

    return Object.freeze({
        getProviderCredentials,
        getAllProviderCredentials,
        getProviderCredentialStatuses,
        setProviderCredentials,
        deleteProviderCredentials
    });
}

module.exports = {
    CREDENTIAL_FILE_PATH,
    PROVIDER_IDS,
    createImageProviderCredentialStore,
    deriveEncryptionKey,
    normalizeProviderCredentials
};
