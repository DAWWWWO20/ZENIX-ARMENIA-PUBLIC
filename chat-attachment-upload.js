"use strict";

const Busboy = require("busboy");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ALLOWED_EXTENSIONS = Object.freeze({
    jpg: "image",
    jpeg: "image",
    png: "image",
    webp: "image",
    heic: "image",
    heif: "image",
    pdf: "document",
    txt: "document",
    mp4: "video",
    webm: "video",
    mov: "video",
    mpeg: "video",
    mpg: "video",
    "3gp": "video"
});

function createUploadError(code, status = 400) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

function getSafeOriginalName(filename) {
    if (typeof filename !== "string" || !filename.trim()) {
        return null;
    }

    const normalized = filename.replace(/\\/g, "/");

    const safeName = path.posix.basename(normalized)
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 180);

    if (!safeName || safeName === "." || safeName === "..") {
        return null;
    }

    return safeName;
}

function classifyFile(filename) {
    const extension = path.extname(filename)
        .slice(1)
        .toLowerCase();

    const kind = ALLOWED_EXTENSIONS[extension];

    if (!kind) {
        return null;
    }

    return {
        extension,
        kind
    };
}



const EXPECTED_BINARY_TYPES = Object.freeze({
    jpg:  { ext: "jpg", mimeTypes: ["image/jpeg"] },
    jpeg: { ext: "jpg", mimeTypes: ["image/jpeg"] },
    png:  { ext: "png", mimeTypes: ["image/png"] },
    webp: { ext: "webp", mimeTypes: ["image/webp"] },

    heic: {
        ext: "heic",
        mimeTypes: ["image/heic", "image/heif"]
    },
    heif: {
        ext: "heic",
        mimeTypes: ["image/heic", "image/heif"]
    },

    pdf: { ext: "pdf", mimeTypes: ["application/pdf"] },

    mp4: { ext: "mp4", mimeTypes: ["video/mp4"] },
    webm: { ext: "webm", mimeTypes: ["video/webm"] },
    mov: { ext: "mov", mimeTypes: ["video/quicktime"] },

    mpeg: {
        ext: "mpg",
        mimeTypes: ["video/mpeg", "video/mp2p"]
    },
    mpg: {
        ext: "mpg",
        mimeTypes: ["video/mpeg", "video/mp2p"]
    },

    "3gp": { ext: "3gp", mimeTypes: ["video/3gpp"] }
});

async function validateTextFile(filePath) {
    const decoder = new TextDecoder("utf-8", {
        fatal: true
    });

    const allowedControls = new Set([
        0x09,
        0x0A,
        0x0C,
        0x0D
    ]);

    try {
        for await (const chunk of fs.createReadStream(filePath)) {
            for (const byte of chunk) {
                if (
                    byte === 0x00 ||
                    (byte < 0x20 && !allowedControls.has(byte)) ||
                    byte === 0x7F
                ) {
                    throw createUploadError("INVALID_TEXT_FILE", 415);
                }
            }

            decoder.decode(chunk, { stream: true });
        }

        decoder.decode();

    } catch (error) {
        if (error?.code === "INVALID_TEXT_FILE") {
            throw error;
        }

        if (error instanceof TypeError) {
            throw createUploadError("INVALID_TEXT_FILE", 415);
        }

        throw createUploadError("TEXT_FILE_VALIDATION_FAILED", 500);
    }

    return "text/plain";
}

async function validateStagedFile(filePath, extension) {
    if (extension === "txt") {
        return validateTextFile(filePath);
    }

    const expected = EXPECTED_BINARY_TYPES[extension];

    if (!expected) {
        throw createUploadError("UNSUPPORTED_FILE_TYPE", 415);
    }

    let fileTypeFromFile;

    try {
        const fileTypeModule = await import("file-type");
        fileTypeFromFile = fileTypeModule.fileTypeFromFile;

    } catch {
        throw createUploadError(
            "FILE_TYPE_VALIDATION_UNAVAILABLE",
            500
        );
    }

    let detected;

    try {
        detected = await fileTypeFromFile(filePath);

    } catch {
        throw createUploadError(
            "FILE_TYPE_DETECTION_FAILED",
            500
        );
    }

    if (!detected) {
        throw createUploadError(
            "FILE_CONTENT_TYPE_MISMATCH",
            415
        );
    }

    const detectedExtension = String(
        detected.ext || ""
    ).toLowerCase();

    const detectedMime = String(
        detected.mime || ""
    ).toLowerCase();

    if (
        detectedExtension !== expected.ext ||
        !expected.mimeTypes.includes(detectedMime)
    ) {
        throw createUploadError(
            "FILE_CONTENT_TYPE_MISMATCH",
            415
        );
    }

    return detectedMime;
}

async function removeStagingDirectory(directory) {
    await fs.promises.rm(directory, {
        recursive: true,
        force: true
    });
}

async function parseChatMultipart(req, options = {}) {
    const contentType =
        req.headers?.["content-type"] || "";

    if (!/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
        return null;
    }

    const {
        attachmentsDirectory,
        maxFiles,
        maxFileBytes,
        maxVideoBytes,
        maxRequestBytes
    } = options;

    if (
        typeof attachmentsDirectory !== "string" ||
        !Number.isSafeInteger(maxFiles) ||
        maxFiles < 1 ||
        maxFiles > 20 ||
        !Number.isSafeInteger(maxFileBytes) ||
        maxFileBytes < 1 ||
        !Number.isSafeInteger(maxVideoBytes) ||
        maxVideoBytes < maxFileBytes ||
        maxVideoBytes >= Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(maxRequestBytes) ||
        maxRequestBytes < maxVideoBytes ||
        maxRequestBytes >= Number.MAX_SAFE_INTEGER
    ) {
        throw createUploadError("INVALID_UPLOAD_POLICY", 500);
    }

    const contentLengthHeader = req.headers?.["content-length"];

    if (contentLengthHeader !== undefined) {
        if (
            typeof contentLengthHeader !== "string" ||
            !/^\d+$/.test(contentLengthHeader)
        ) {
            req.resume();
            throw createUploadError("INVALID_CONTENT_LENGTH", 400);
        }

        const contentLength = Number(contentLengthHeader);

        if (!Number.isSafeInteger(contentLength)) {
            req.resume();
            throw createUploadError("INVALID_CONTENT_LENGTH", 400);
        }

        if (contentLength > maxRequestBytes) {
            req.resume();
            throw createUploadError("REQUEST_TOO_LARGE", 413);
        }
    }

    const stagingDirectory = path.join(
        path.resolve(attachmentsDirectory),
        ".staging",
        crypto.randomUUID()
    );

    await fs.promises.mkdir(stagingDirectory, {
        recursive: true,
        mode: 0o700
    });

    return new Promise((resolve, reject) => {
        let parser;

        try {
            parser = Busboy({
                headers: req.headers,
                defParamCharset: "utf8",
                preservePath: false,
                limits: {
                    fieldNameSize: 100,
                    fieldSize: 15 * 1024 * 1024,
                    fields: 3,
                    files: maxFiles + 1,
                    fileSize: maxVideoBytes + 1,
                    parts: maxFiles + 3,
                    headerPairs: 100
                }
            });
        } catch (error) {
            removeStagingDirectory(stagingDirectory)
                .catch(cleanupError => {
                    console.error(
                        "ZENIX MULTIPART STAGING CLEANUP ERROR:",
                        cleanupError.message
                    );
                })
                .finally(() => {
                    reject(
                        createUploadError(
                            "INVALID_MULTIPART_REQUEST",
                            400
                        )
                    );
                });

            return;
        }

        const fields = Object.create(null);
        const files = [];
        const fileTasks = [];

        let fatalError = null;
        let fileCount = 0;
        let receivedBytes = 0;
        let requestTooLarge = false;

        function fail(code, status = 400) {
            if (!fatalError) {
                fatalError = createUploadError(code, status);
            }
        }

        parser.on("field", (name, value, info) => {
            if (
                info.nameTruncated ||
                info.valueTruncated
            ) {
                fail("MULTIPART_FIELD_TOO_LARGE", 413);
                return;
            }

            if (!["sessionId", "history"].includes(name)) {
                fail("UNEXPECTED_MULTIPART_FIELD", 400);
                return;
            }

            if (Object.prototype.hasOwnProperty.call(fields, name)) {
                fail("DUPLICATE_MULTIPART_FIELD", 400);
                return;
            }

            fields[name] = value;
        });

        parser.on("file", (fieldName, fileStream, info) => {
            fileCount++;
            const fileIndex = fileCount;

            if (requestTooLarge) {
                fileStream.resume();
                return;
            }

            if (fileCount > maxFiles) {
                fail("TOO_MANY_FILES", 413);
                fileStream.resume();
                return;
            }

            if (fieldName !== "files") {
                fail("INVALID_FILE_FIELD", 400);
                fileStream.resume();
                return;
            }

            const originalName = getSafeOriginalName(
                info?.filename
            );

            if (!originalName) {
                fail("INVALID_FILE_NAME", 400);
                fileStream.resume();
                return;
            }

            const classification = classifyFile(originalName);

            if (!classification) {
                fail("UNSUPPORTED_FILE_TYPE", 415);
                fileStream.resume();
                return;
            }

            const fileLimit =
                classification.kind === "video"
                    ? maxVideoBytes
                    : maxFileBytes;

            const fileId = crypto.randomUUID();

            const tempPath = path.join(
                stagingDirectory,
                fileId + ".upload"
            );

            let output;

            try {
                output = fs.createWriteStream(tempPath, {
                    flags: "wx",
                    mode: 0o600
                });
            } catch (error) {
                fail("UPLOAD_STORAGE_FAILED", 500);
                fileStream.resume();
                return;
            }

            const fileTask = new Promise(resolveTask => {
                let size = 0;
                let tooLarge = false;
                let writeFailed = false;
                let streamEnded = false;
                let outputFinished = false;
                let finalized = false;

                function finalize() {
                    if (
                        finalized ||
                        !streamEnded ||
                        !outputFinished
                    ) {
                        return;
                    }

                    finalized = true;

                    if (
                        requestTooLarge ||
                        tooLarge ||
                        writeFailed ||
                        fileStream.truncated
                    ) {
                        fs.promises.unlink(tempPath)
                            .catch(() => {})
                            .finally(resolveTask);

                        return;
                    }

                    validateStagedFile(
                        tempPath,
                        classification.extension
                    )
                        .then(detectedMimeType => {
                            files.push({
                                id: fileId,
                                originalName,
                                extension: classification.extension,
                                kind: classification.kind,
                                mimeType: detectedMimeType,
                                size,
                                tempPath,
                                index: fileIndex
                            });

                            resolveTask();
                        })
                        .catch(error => {
                            fail(
                                error?.code || "FILE_CONTENT_TYPE_MISMATCH",
                                error?.status || 415
                            );

                            fs.promises.unlink(tempPath)
                                .catch(() => {})
                                .finally(resolveTask);
                        });
                }

                output.on("error", error => {
                    writeFailed = true;
                    fail("UPLOAD_WRITE_FAILED", 500);

                    outputFinished = true;
                    fileStream.resume();

                    finalize();
                });

                output.on("finish", () => {
                    outputFinished = true;
                    finalize();
                });

                output.on("close", () => {
                    if (!output.writableFinished) {
                        outputFinished = true;
                        finalize();
                    }
                });

                fileStream.on("data", chunk => {
                    if (requestTooLarge || tooLarge || writeFailed) {
                        return;
                    }

                    size += chunk.length;

                    if (size > fileLimit) {
                        tooLarge = true;
                        fail("FILE_TOO_LARGE", 413);

                        output.end();
                        return;
                    }

                    if (!output.write(chunk)) {
                        fileStream.pause();

                        output.once("drain", () => {
                            fileStream.resume();
                        });
                    }
                });

                fileStream.once("limit", () => {
                    tooLarge = true;
                    fail("FILE_TOO_LARGE", 413);

                    if (!output.destroyed) {
                        output.end();
                    }
                });

                fileStream.once("error", error => {
                    writeFailed = true;
                    fail("UPLOAD_STREAM_FAILED", 400);

                    fileStream.resume();

                    if (!output.destroyed && !output.writableEnded) {
                        output.end();
                    }
                });

                fileStream.once("close", () => {
                    if (!streamEnded) {
                        streamEnded = true;

                        if (!output.destroyed && !output.writableEnded) {
                            output.end();
                        }
                    }

                    finalize();
                });

                fileStream.once("end", () => {
                    streamEnded = true;

                    if (!output.destroyed && !output.writableEnded) {
                        output.end();
                    }

                    finalize();
                });
            });

            fileTasks.push(fileTask);
        });

        parser.on("filesLimit", () => {
            fail("TOO_MANY_FILES", 413);
        });

        parser.on("fieldsLimit", () => {
            fail("TOO_MANY_FIELDS", 400);
        });

        parser.on("partsLimit", () => {
            fail("TOO_MANY_MULTIPART_PARTS", 413);
        });

        parser.on("error", error => {
            fail("MULTIPART_PARSE_FAILED", 400);

            // Stop parsing malformed input and drain the request.
            req.unpipe(parser);

            if (!parser.destroyed) {
                parser.destroy();
            }

            if (!req.destroyed && !req.readableEnded) {
                req.resume();
            }
        });

        req.on("data", chunk => {
            if (requestTooLarge) {
                return;
            }

            const chunkBytes = Buffer.isBuffer(chunk)
                ? chunk.length
                : Buffer.byteLength(String(chunk));

            if (chunkBytes > maxRequestBytes - receivedBytes) {
                requestTooLarge = true;
                fail("REQUEST_TOO_LARGE", 413);
                return;
            }

            receivedBytes += chunkBytes;
        });

        req.once("aborted", () => {
            fail("UPLOAD_REQUEST_ABORTED", 400);
        });

        req.once("error", error => {
            fail("UPLOAD_REQUEST_FAILED", 400);
        });

        parser.once("close", async () => {
            try {
                await Promise.all(fileTasks);

                if (fatalError) {
                    await removeStagingDirectory(stagingDirectory);
                    reject(fatalError);
                    return;
                }

                files.sort((a, b) => a.index - b.index);

                resolve({
                    fields,
                    files,
                    stagingDirectory,

                    cleanup: async () => {
                        await removeStagingDirectory(
                            stagingDirectory
                        );
                    }
                });

            } catch (error) {
                await removeStagingDirectory(stagingDirectory)
                    .catch(() => {});

                reject(
                    createUploadError(
                        "UPLOAD_CLEANUP_FAILED",
                        500
                    )
                );
            }
        });

        try {
            req.pipe(parser);
        } catch (error) {
            fail("MULTIPART_PIPE_FAILED", 400);
            parser.destroy();
        }
    });
}


async function commitChatAttachments(
    upload,
    attachmentsDirectory,
    chatId,
    options = {}
) {
    const validChatId =
        typeof chatId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(chatId);

    if (
        !upload ||
        !Array.isArray(upload.files) ||
        typeof upload.stagingDirectory !== "string" ||
        typeof attachmentsDirectory !== "string" ||
        !validChatId
    ) {
        throw createUploadError("INVALID_STAGED_UPLOAD", 400);
    }

    const objectStorage = options?.objectStorage || null;
    const userId = options?.userId || null;

    if (
        objectStorage &&
        (
            !/^USER_[0-9]{3,}$/.test(userId || "") ||
            typeof objectStorage.putFile !== "function" ||
            typeof objectStorage.deleteFile !== "function"
        )
    ) {
        throw createUploadError(
            "INVALID_USER_FILE_OBJECT_STORAGE",
            500
        );
    }

    const root = path.resolve(attachmentsDirectory);
    const stagingDirectory = path.resolve(
        upload.stagingDirectory
    );

    const stagingRoot = path.join(root, ".staging");

    if (
        path.dirname(stagingDirectory) !== stagingRoot ||
        !/^[0-9a-f-]{36}$/i.test(path.basename(stagingDirectory))
    ) {
        throw createUploadError("INVALID_STAGING_DIRECTORY", 400);
    }

    const chatDirectory = path.resolve(root, chatId);

    if (path.dirname(chatDirectory) !== root) {
        throw createUploadError("INVALID_ATTACHMENT_PATH", 400);
    }

    let createdChatDirectory = false;

    try {
        await fs.promises.mkdir(chatDirectory, {
            recursive: false,
            mode: 0o700
        });

        createdChatDirectory = true;

    } catch (error) {
        if (error.code !== "EEXIST") {
            throw createUploadError(
                "ATTACHMENT_DIRECTORY_CREATE_FAILED",
                500
            );
        }

        const directoryStat = await fs.promises.lstat(
            chatDirectory
        );

        if (
            !directoryStat.isDirectory() ||
            directoryStat.isSymbolicLink()
        ) {
            throw createUploadError(
                "INVALID_ATTACHMENT_DIRECTORY",
                500
            );
        }
    }

    const committedPaths = [];
    const committedObjects = [];
    const metadata = [];

    let rolledBack = false;

    async function rollback() {
        if (rolledBack) return;

        const failures = [];

        for (const filePath of [...committedPaths].reverse()) {
            try {
                await fs.promises.unlink(filePath);
            } catch (error) {
                if (error.code !== "ENOENT") {
                    failures.push(error);
                }
            }
        }

        for (const objectIdentity of [...committedObjects].reverse()) {
            try {
                await objectStorage.deleteFile(objectIdentity);
            } catch (error) {
                failures.push(error);
            }
        }

        if (createdChatDirectory) {
            try {
                await fs.promises.rmdir(chatDirectory);
            } catch (error) {
                if (
                    !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)
                ) {
                    failures.push(error);
                }
            }
        }

        if (failures.length > 0) {
            throw new Error("ATTACHMENT_ROLLBACK_FAILED");
        }

        rolledBack = true;
    }

    try {
        const seenIds = new Set();

        for (const file of upload.files) {
            if (
                !file ||
                typeof file !== "object" ||
                typeof file.id !== "string" ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(file.id) ||
                seenIds.has(file.id)
            ) {
                throw createUploadError(
                    "INVALID_ATTACHMENT_ID",
                    400
                );
            }

            seenIds.add(file.id);

            const safeName = getSafeOriginalName(
                file.originalName
            );

            const classification = safeName
                ? classifyFile(safeName)
                : null;

            if (
                !classification ||
                classification.extension !== file.extension ||
                classification.kind !== file.kind
            ) {
                throw createUploadError(
                    "INVALID_ATTACHMENT_METADATA",
                    415
                );
            }

            const validMimeType =
                classification.extension === "txt"
                    ? file.mimeType === "text/plain"
                    : EXPECTED_BINARY_TYPES[classification.extension]
                        ?.mimeTypes.includes(file.mimeType);

            if (!validMimeType) {
                throw createUploadError(
                    "INVALID_ATTACHMENT_MIME_TYPE",
                    415
                );
            }

            if (
                !Number.isSafeInteger(file.size) ||
                file.size <= 0
            ) {
                throw createUploadError(
                    "INVALID_ATTACHMENT_SIZE",
                    400
                );
            }

            const sourcePath = path.resolve(file.tempPath);

            if (
                path.dirname(sourcePath) !== stagingDirectory ||
                path.basename(sourcePath) !== file.id + ".upload"
            ) {
                throw createUploadError(
                    "INVALID_STAGED_FILE_PATH",
                    400
                );
            }

            const sourceStat = await fs.promises.lstat(
                sourcePath
            );

            if (
                !sourceStat.isFile() ||
                sourceStat.isSymbolicLink() ||
                sourceStat.size !== file.size
            ) {
                throw createUploadError(
                    "STAGED_FILE_VALIDATION_FAILED",
                    500
                );
            }

            const destinationPath = path.join(
                chatDirectory,
                file.id + "." + classification.extension
            );

            // Х„Х«ХЎХµХ¶ Х¶ХёЦЂ Ц†ХЎХµХ¬ ХҐХ¶Ц„ ХЅХїХҐХІХ®ХёЦ‚ХґЦ‰
            // ФіХёХµХёЦ‚Х©ХµХёЦ‚Х¶ ХёЦ‚Х¶ХҐЦЃХёХІ Ц†ХЎХµХ¬ХЁ ХҐЦЂХўХҐЦ„ Х№ХҐХ¶Ц„ ХѕХҐЦЂХЎХЈЦЂХёЦ‚ХґЦ‰
            await fs.promises.copyFile(
                sourcePath,
                destinationPath,
                fs.constants.COPYFILE_EXCL
            );

            committedPaths.push(destinationPath);

            if (objectStorage) {
                const objectIdentity = {
                    userId,
                    chatId,
                    attachmentId: file.id,
                    extension: classification.extension,
                    mimeType: file.mimeType,
                    size: file.size
                };

                committedObjects.push(objectIdentity);

                await objectStorage.putFile({
                    ...objectIdentity,
                    body: fs.createReadStream(sourcePath)
                });
            }

            await fs.promises.unlink(sourcePath);

            metadata.push({
                id: file.id,
                name: safeName,
                mimeType: file.mimeType,
                size: file.size,
                kind: file.kind,
                ...(objectStorage
                    ? { storageProvider: "neon-s3-user-file" }
                    : {})
            });
        }

        return {
            attachments: metadata,
            rollback
        };

    } catch (error) {
        await rollback().catch(rollbackError => {
            console.error(
                "ZENIX ATTACHMENT ROLLBACK ERROR:",
                rollbackError.message
            );
        });

        if (Number.isInteger(error?.status)) {
            throw error;
        }

        throw createUploadError(
            "ATTACHMENT_COMMIT_FAILED",
            500
        );
    }
}

module.exports = {
    parseChatMultipart,
    commitChatAttachments,
    classifyFile,
    getSafeOriginalName
};
