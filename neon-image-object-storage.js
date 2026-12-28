"use strict";

const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const USER_ID_PATTERN = /^USER_\d{3,}$/;
const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IMAGE_TYPES = Object.freeze({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp"
});

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function fail(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateBucket(bucket) {
    if (
        typeof bucket !== "string" ||
        !/^(?=.{3,63}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(bucket) ||
        bucket.includes("..")
    ) {
        throw fail("INVALID_NEON_S3_BUCKET");
    }

    return bucket;
}

function normalizeIdentity(input) {
    if (
        !input ||
        typeof input !== "object" ||
        !USER_ID_PATTERN.test(input.userId || "") ||
        !UUID_PATTERN.test(input.chatId || "") ||
        !UUID_PATTERN.test(input.attachmentId || "") ||
        !IMAGE_TYPES[input.mimeType]
    ) {
        throw fail("INVALID_IMAGE_OBJECT_IDENTITY");
    }

    const extension = IMAGE_TYPES[input.mimeType];

    return {
        userId: input.userId,
        chatId: input.chatId.toLowerCase(),
        attachmentId: input.attachmentId.toLowerCase(),
        mimeType: input.mimeType,
        extension,
        key:
            "users/" +
            input.userId +
            "/chats/" +
            input.chatId.toLowerCase() +
            "/" +
            input.attachmentId.toLowerCase() +
            "." +
            extension
    };
}

function validateExpectedSize(size) {
    if (
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > MAX_IMAGE_BYTES
    ) {
        throw fail("INVALID_IMAGE_OBJECT_SIZE");
    }

    return size;
}

function validateOwnerMetadata(response, identity) {
    const metadata = response?.Metadata;

    if (
        !metadata ||
        metadata["zenix-user-id"] !== identity.userId ||
        metadata["zenix-chat-id"] !== identity.chatId ||
        metadata["zenix-attachment-id"] !== identity.attachmentId
    ) {
        throw fail("IMAGE_OBJECT_OWNER_MISMATCH");
    }
}

function validateObjectResponse(response, identity, expectedSize) {
    validateOwnerMetadata(response, identity);

    if (
        response.ContentLength !== expectedSize ||
        response.ContentType !== identity.mimeType
    ) {
        throw fail("IMAGE_OBJECT_METADATA_MISMATCH");
    }
}

function buildImageObjectKey(input) {
    return normalizeIdentity(input).key;
}

function createNeonImageObjectStorage(options = {}) {
    if (!options || typeof options !== "object") {
        throw fail("INVALID_NEON_STORAGE_OPTIONS");
    }

    const env = options.env || process.env;
    const bucket = validateBucket(
        options.bucket || env.ZENIX_NEON_S3_BUCKET
    );

    let client = options.client;
    let ownsClient = false;

    if (!client) {
        const endpointValue = env.ZENIX_NEON_S3_ENDPOINT;
        const region = env.ZENIX_NEON_S3_REGION;
        const accessKeyId = env.ZENIX_NEON_S3_ACCESS_KEY_ID;
        const secretAccessKey = env.ZENIX_NEON_S3_SECRET_ACCESS_KEY;

        let endpoint;

        try {
            endpoint = new URL(endpointValue);
        } catch {
            throw fail("INVALID_NEON_S3_ENDPOINT");
        }

        if (
            endpoint.protocol !== "https:" ||
            !endpoint.hostname ||
            endpoint.username ||
            endpoint.password ||
            endpoint.search ||
            endpoint.hash ||
            endpoint.pathname !== "/"
        ) {
            throw fail("INVALID_NEON_S3_ENDPOINT");
        }

        if (
            typeof region !== "string" ||
            !/^[a-z]{2}(?:-[a-z0-9]+)+-\d$/.test(region) ||
            typeof accessKeyId !== "string" ||
            !accessKeyId.trim() ||
            typeof secretAccessKey !== "string" ||
            !secretAccessKey.trim()
        ) {
            throw fail("NEON_S3_CONFIGURATION_INCOMPLETE");
        }

        client = new S3Client({
            region,
            endpoint: endpoint.toString(),
            forcePathStyle: true,
            requestChecksumCalculation: "WHEN_REQUIRED",
            responseChecksumValidation: "WHEN_REQUIRED",
            credentials: {
                accessKeyId,
                secretAccessKey
            }
        });

        ownsClient = true;
    }

    if (!client || typeof client.send !== "function") {
        throw fail("INVALID_NEON_S3_CLIENT");
    }

    async function putImage(input) {
        const identity = normalizeIdentity(input);
        const body = input.body;

        if (!Buffer.isBuffer(body)) {
            throw fail("INVALID_IMAGE_OBJECT_BODY");
        }

        validateExpectedSize(body.length);

        await client.send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: identity.key,
                Body: body,
                ContentLength: body.length,
                ContentType: identity.mimeType,
                CacheControl: "private, no-store",
                Metadata: {
                    "zenix-user-id": identity.userId,
                    "zenix-chat-id": identity.chatId,
                    "zenix-attachment-id": identity.attachmentId
                }
            })
        );

        return {
            size: body.length,
            mimeType: identity.mimeType,
            extension: identity.extension
        };
    }

    async function getImage(input) {
        const identity = normalizeIdentity(input);
        const expectedSize = validateExpectedSize(input.expectedSize);

        const response = await client.send(
            new GetObjectCommand({
                Bucket: bucket,
                Key: identity.key
            })
        );

        validateObjectResponse(response, identity, expectedSize);

        if (!response.Body) {
            throw fail("IMAGE_OBJECT_BODY_MISSING");
        }

        return {
            body: response.Body,
            size: response.ContentLength,
            mimeType: response.ContentType
        };
    }

    async function headImage(input) {
        const identity = normalizeIdentity(input);
        const expectedSize = validateExpectedSize(input.expectedSize);

        const response = await client.send(
            new HeadObjectCommand({
                Bucket: bucket,
                Key: identity.key
            })
        );

        validateObjectResponse(response, identity, expectedSize);

        return {
            size: response.ContentLength,
            mimeType: response.ContentType
        };
    }

    async function deleteImage(input) {
        const identity = normalizeIdentity(input);

        await client.send(
            new DeleteObjectCommand({
                Bucket: bucket,
                Key: identity.key
            })
        );

        return true;
    }

    function destroy() {
        if (ownsClient && typeof client.destroy === "function") {
            client.destroy();
        }
    }

    return Object.freeze({
        putImage,
        getImage,
        headImage,
        deleteImage,
        destroy
    });
}

module.exports = {
    createNeonImageObjectStorage,
    buildImageObjectKey,
    MAX_IMAGE_BYTES
};