"use strict";

const fs = require("node:fs");

const BASE_URL =
    "https://generativelanguage.googleapis.com";

const ALLOWED_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
    "application/pdf",
    "text/plain",
    "video/mp4",
    "video/webm",
    "video/mov",
    "video/mpg",
    "video/mpeg",

    "video/3gpp"
]);

function createGeminiFileError(code, status = 502) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function validateApiKey(apiKey) {
    if (
        typeof apiKey !== "string" ||
        !apiKey.trim()
    ) {
        throw createGeminiFileError(
            "GEMINI_API_KEY_MISSING",
            503
        );
    }
}

function validateFileName(fileName) {
    return (
        typeof fileName === "string" &&
        /^files\/[a-z0-9-]{1,40}$/i.test(fileName)
    );
}

function getFileUrl(fileName, apiKey) {
    if (!validateFileName(fileName)) {
        throw createGeminiFileError(
            "INVALID_GEMINI_FILE_NAME"
        );
    }

    const encodedName = fileName
        .split("/")
        .map(encodeURIComponent)
        .join("/");

    return (
        BASE_URL +
        "/v1beta/" +
        encodedName +
        "?key=" +
        encodeURIComponent(apiKey)
    );
}

async function uploadGeminiFile(options = {}) {
    const {
        filePath,
        mimeType,
        displayName,
        apiKey,
        fetchImpl = globalThis.fetch,
        uploadTimeoutMs = 15 * 60 * 1000
    } = options;

    validateApiKey(apiKey);

    if (
        typeof fetchImpl !== "function" ||
        typeof filePath !== "string" ||
        !filePath.trim() ||
        !ALLOWED_MIME_TYPES.has(mimeType) ||
        !Number.isSafeInteger(uploadTimeoutMs) ||
        uploadTimeoutMs <= 0
    ) {
        throw createGeminiFileError(
            "INVALID_GEMINI_UPLOAD_OPTIONS",
            400
        );
    }

    const safeDisplayName = String(
        displayName || "zenix-attachment"
    )
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 512);

    const absolutePath = require("node:path").resolve(filePath);

    let stat;

    try {
        stat = await fs.promises.lstat(absolutePath);
    } catch {
        throw createGeminiFileError(
            "GEMINI_UPLOAD_SOURCE_NOT_FOUND",
            400
        );
    }

    if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size <= 0 ||
        !Number.isSafeInteger(stat.size)
    ) {
        throw createGeminiFileError(
            "INVALID_GEMINI_UPLOAD_SOURCE",
            400
        );
    }

    // STEP 1: START RESUMABLE UPLOAD

    let startResponse;

    try {
        startResponse = await fetchImpl(
            BASE_URL +
            "/upload/v1beta/files?key=" +
            encodeURIComponent(apiKey),
            {
                method: "POST",
                headers: {
                    "X-Goog-Upload-Protocol": "resumable",
                    "X-Goog-Upload-Command": "start",
                    "X-Goog-Upload-Header-Content-Length":
                        String(stat.size),
                    "X-Goog-Upload-Header-Content-Type":
                        mimeType,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    file: {
                        display_name: safeDisplayName
                    }
                }),
                signal: AbortSignal.timeout(60000)
            }
        );
    } catch {
        throw createGeminiFileError(
            "GEMINI_UPLOAD_START_NETWORK_ERROR"
        );
    }

    if (!startResponse.ok) {
        const errorText = await startResponse.text();

        console.error(
            "GEMINI UPLOAD START ERROR:",
            startResponse.status,
            errorText.slice(0, 300)
        );

        throw createGeminiFileError(
            "GEMINI_UPLOAD_START_FAILED"
        );
    }

    const uploadUrl =
        startResponse.headers.get("x-goog-upload-url");

    if (!uploadUrl) {
        throw createGeminiFileError(
            "GEMINI_UPLOAD_URL_MISSING"
        );
    }

    let parsedUploadUrl;

    try {
        parsedUploadUrl = new URL(uploadUrl);
    } catch {
        throw createGeminiFileError(
            "INVALID_GEMINI_UPLOAD_URL"
        );
    }

    if (
        parsedUploadUrl.protocol !== "https:" ||
        parsedUploadUrl.hostname !==
            "generativelanguage.googleapis.com"
    ) {
        throw createGeminiFileError(
            "INVALID_GEMINI_UPLOAD_URL"
        );
    }

    // STEP 2: STREAM FILE BYTES

    const stream = fs.createReadStream(absolutePath);

    let uploadResponse;

    try {
        uploadResponse = await fetchImpl(
            uploadUrl,
            {
                method: "POST",
                headers: {
                    "Content-Length": String(stat.size),
                    "X-Goog-Upload-Offset": "0",
                    "X-Goog-Upload-Command":
                        "upload, finalize",
                    "Content-Type": mimeType
                },
                body: stream,
                duplex: "half",
                signal: AbortSignal.timeout(
                    uploadTimeoutMs
                )
            }
        );
    } catch {
        stream.destroy();

        throw createGeminiFileError(
            "GEMINI_FILE_TRANSFER_FAILED"
        );
    }

    if (!uploadResponse.ok) {
        const errorText = await uploadResponse.text();

        console.error(
            "GEMINI FILE UPLOAD ERROR:",
            uploadResponse.status,
            errorText.slice(0, 300)
        );

        throw createGeminiFileError(
            "GEMINI_FILE_UPLOAD_FAILED"
        );
    }

    let uploadData;

    try {
        uploadData = await uploadResponse.json();
    } catch {
        throw createGeminiFileError(
            "GEMINI_FILE_RESPONSE_INVALID"
        );
    }

    const file = uploadData?.file;

    if (
        !file ||
        !validateFileName(file.name) ||
        typeof file.uri !== "string" ||
        !file.uri.startsWith(
            "https://generativelanguage.googleapis.com/"
        )
    ) {
        throw createGeminiFileError(
            "GEMINI_FILE_METADATA_INVALID"
        );
    }

    return {
        name: file.name,
        uri: file.uri,
        mimeType: file.mimeType || mimeType,
        state: file.state || "PROCESSING"
    };
}

async function getGeminiFile(
    fileName,
    apiKey,
    fetchImpl = globalThis.fetch
) {
    validateApiKey(apiKey);

    if (typeof fetchImpl !== "function") {
        throw createGeminiFileError(
            "GEMINI_FETCH_UNAVAILABLE",
            503
        );
    }

    const response = await fetchImpl(
        getFileUrl(fileName, apiKey),
        {
            method: "GET",
            signal: AbortSignal.timeout(30000)
        }
    );

    if (!response.ok) {
        const errorText = await response.text();

        console.error(
            "GEMINI FILE STATUS ERROR:",
            response.status,
            errorText.slice(0, 300)
        );

        throw createGeminiFileError(
            "GEMINI_FILE_STATUS_FAILED"
        );
    }

    const data = await response.json();

    if (!data || data.name !== fileName) {
        throw createGeminiFileError(
            "GEMINI_FILE_STATUS_INVALID"
        );
    }

    return data;
}

async function waitForGeminiFileActive(options = {}) {
    const {
        fileName,
        apiKey,
        fetchImpl = globalThis.fetch,
        timeoutMs = 15 * 60 * 1000,
        pollIntervalMs = 3000
    } = options;

    if (
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs <= 0 ||
        !Number.isSafeInteger(pollIntervalMs) ||
        pollIntervalMs < 500
    ) {
        throw createGeminiFileError(
            "INVALID_GEMINI_POLL_OPTIONS",
            400
        );
    }

    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        const file = await getGeminiFile(
            fileName,
            apiKey,
            fetchImpl
        );

        if (file.state === "ACTIVE") {
            return file;
        }

        if (file.state === "FAILED") {
            throw createGeminiFileError(
                "GEMINI_FILE_PROCESSING_FAILED"
            );
        }

        if (
            file.state &&
            !["PROCESSING", "STATE_UNSPECIFIED"].includes(
                file.state
            )
        ) {
            throw createGeminiFileError(
                "UNKNOWN_GEMINI_FILE_STATE"
            );
        }

        await new Promise(resolve =>
            setTimeout(resolve, pollIntervalMs)
        );
    }

    throw createGeminiFileError(
        "GEMINI_FILE_PROCESSING_TIMEOUT"
    );
}

async function deleteGeminiFile(
    fileName,
    apiKey,
    fetchImpl = globalThis.fetch
) {
    validateApiKey(apiKey);

    const response = await fetchImpl(
        getFileUrl(fileName, apiKey),
        {
            method: "DELETE",
            signal: AbortSignal.timeout(30000)
        }
    );

    if (response.status === 404) {
        return true;
    }

    if (!response.ok) {
        const errorText = await response.text();

        console.error(
            "GEMINI FILE DELETE ERROR:",
            response.status,
            errorText.slice(0, 300)
        );

        throw createGeminiFileError(
            "GEMINI_FILE_DELETE_FAILED"
        );
    }

    return true;
}

module.exports = {
    uploadGeminiFile,
    getGeminiFile,
    waitForGeminiFileActive,
    deleteGeminiFile
};