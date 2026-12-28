"use strict";

const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const MAX_USER_FILE_BYTES = 500 * 1024 * 1024;
const USER_ID_PATTERN = /^USER_\d{3,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILE_TYPES = Object.freeze({
    jpg:  ["image/jpeg"],
    jpeg: ["image/jpeg"],
    png:  ["image/png"],
    webp: ["image/webp"],
    heic: ["image/heic", "image/heif"],
    heif: ["image/heic", "image/heif"],
    pdf:  ["application/pdf"],
    txt:  ["text/plain"],
    mp4:  ["video/mp4"],
    webm: ["video/webm"],
    mov:  ["video/quicktime"],
    mpeg: ["video/mpeg", "video/mp2p"],
    mpg:  ["video/mpeg", "video/mp2p"],
    "3gp": ["video/3gpp"]
});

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

function validateSize(size) {
    if (
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > MAX_USER_FILE_BYTES
    ) {
        throw fail("INVALID_USER_FILE_OBJECT_SIZE");
    }

    return size;
}

function normalizeIdentity(input) {
    if (
        !input ||
        typeof input !== "object" ||
        !USER_ID_PATTERN.test(input.userId || "") ||
        !UUID_PATTERN.test(input.chatId || "") ||
        !UUID_PATTERN.test(input.attachmentId || "")
    ) {
        throw fail("INVALID_USER_FILE_OBJECT_IDENTITY");
    }

    const extension = input.extension;
    const mimeType = input.mimeType;

    if (
        typeof extension !== "string" ||
        !Object.prototype.hasOwnProperty.call(FILE_TYPES, extension) ||
        !FILE_TYPES[extension].includes(mimeType)
    ) {
        throw fail("INVALID_USER_FILE_OBJECT_TYPE");
    }

    const userId = input.userId;
    const chatId = input.chatId.toLowerCase();
    const attachmentId = input.attachmentId.toLowerCase();

    return {
        userId,
        chatId,
        attachmentId,
        extension,
        mimeType,
        key:
            "users/" + userId +
            "/chats/" + chatId +
            "/attachments/" +
            attachmentId + "." + extension
    };
}

function validateOwnerMetadata(response, identity) {
    const metadata = response?.Metadata;

    if (
        !metadata ||
        metadata["zenix-user-id"] !== identity.userId ||
        metadata["zenix-chat-id"] !== identity.chatId ||
        metadata["zenix-attachment-id"] !== identity.attachmentId ||
        metadata["zenix-file-extension"] !== identity.extension
    ) {
        throw fail("USER_FILE_OBJECT_OWNER_MISMATCH");
    }
}

function validateObjectResponse(response, identity, expectedSize) {
    validateOwnerMetadata(response, identity);

    if (
        response.ContentLength !== expectedSize ||
        response.ContentType !== identity.mimeType
    ) {
        throw fail("USER_FILE_OBJECT_METADATA_MISMATCH");
    }
}

function buildUserFileObjectKey(input) {
    return normalizeIdentity(input).key;
}

function createNeonUserFileObjectStorage(options = {}) {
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

    async function putFile(input) {
        const identity = normalizeIdentity(input);
        const size = validateSize(input.size);
        const body = input.body;

        if (!body || typeof body.pipe !== "function") {
            throw fail("INVALID_USER_FILE_OBJECT_BODY");
        }

        await client.send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: identity.key,
                Body: body,
                ContentLength: size,
                ContentType: identity.mimeType,
                CacheControl: "private, no-store",
                Metadata: {
                    "zenix-user-id": identity.userId,
                    "zenix-chat-id": identity.chatId,
                    "zenix-attachment-id": identity.attachmentId,
                    "zenix-file-extension": identity.extension
                }
            })
        );

        return {
            size,
            mimeType: identity.mimeType,
            extension: identity.extension
        };
    }

    async function getFile(input) {
        const identity = normalizeIdentity(input);
        const expectedSize = validateSize(input.expectedSize);

        const response = await client.send(
            new GetObjectCommand({
                Bucket: bucket,
                Key: identity.key
            })
        );

        validateObjectResponse(response, identity, expectedSize);

        if (!response.Body || typeof response.Body.pipe !== "function") {
            throw fail("USER_FILE_OBJECT_BODY_MISSING");
        }

        return {
            body: response.Body,
            size: response.ContentLength,
            mimeType: response.ContentType
        };
    }

    async function headFile(input) {
        const identity = normalizeIdentity(input);
        const expectedSize = validateSize(input.expectedSize);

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

    async function deleteFile(input) {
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
        putFile,
        getFile,
        headFile,
        deleteFile,
        destroy
    });
}

module.exports = {
    createNeonUserFileObjectStorage,
    buildUserFileObjectKey,
    MAX_USER_FILE_BYTES
};