"use strict";

const { pipeline } = require("node:stream/promises");

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingObject(error) {
    return (
        ["NoSuchKey", "NotFound", "NoSuchObject"].includes(error?.name) ||
        ["NoSuchKey", "NotFound", "NoSuchObject"].includes(error?.Code) ||
        error?.$metadata?.httpStatusCode === 404
    );
}

function sendAttachmentError(res, status, error) {
    return res.status(status).json({
        success: false,
        error
    });
}

async function sendNeonUserFileAttachment({
    req,
    res,
    chatId,
    attachmentId,
    attachment,
    classification,
    fileStorage
}) {
    try {
        const userId = req?.user?.userId;

        if (
            !/^USER_[0-9]{3,}$/.test(userId || "") ||
            typeof chatId !== "string" ||
            !UUID_PATTERN.test(chatId) ||
            typeof attachmentId !== "string" ||
            !UUID_PATTERN.test(attachmentId) ||
            !attachment ||
            attachment.id !== attachmentId ||
            attachment.storageProvider !== "neon-s3-user-file" ||
            !classification ||
            typeof classification.extension !== "string" ||
            !Number.isSafeInteger(attachment.size) ||
            attachment.size <= 0 ||
            typeof attachment.mimeType !== "string" ||
            !fileStorage ||
            typeof fileStorage.getFile !== "function"
        ) {
            return sendAttachmentError(
                res,
                404,
                "ATTACHMENT_NOT_FOUND"
            );
        }

        const result = await fileStorage.getFile({
            userId,
            chatId,
            attachmentId,
            extension: classification.extension,
            mimeType: attachment.mimeType,
            expectedSize: attachment.size
        });

        if (
            !result ||
            !result.body ||
            typeof result.body.pipe !== "function" ||
            result.size !== attachment.size ||
            result.mimeType !== attachment.mimeType
        ) {
            if (result?.body && typeof result.body.destroy === "function") {
                result.body.destroy();
            }

            return sendAttachmentError(
                res,
                404,
                "ATTACHMENT_NOT_FOUND"
            );
        }

        const originalName = String(
            attachment.name || "attachment"
        );

        const safeName = originalName
            .replace(/[\r\n"]/g, "_")
            .replace(/[^\x20-\x7E]/g, "_")
            .slice(0, 150) || "attachment";

        res.status(200);
        res.setHeader("Content-Type", result.mimeType);
        res.setHeader("Content-Length", String(result.size));
        res.setHeader(
            "Content-Disposition",
            "inline; filename=\"" +
                safeName +
                "\"; filename*=UTF-8''" +
                encodeURIComponent(originalName)
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");

        await pipeline(result.body, res);

        return;
    } catch (error) {
        if (res.headersSent || res.destroyed) {
            if (!res.destroyed) {
                res.destroy(error);
            }
            return;
        }

        if (isMissingObject(error)) {
            return sendAttachmentError(
                res,
                404,
                "ATTACHMENT_NOT_FOUND"
            );
        }

        console.error(
            "ZENIX NEON USER FILE DOWNLOAD ERROR:",
            error?.message || "UNKNOWN_ERROR"
        );

        return sendAttachmentError(
            res,
            500,
            "ATTACHMENT_DOWNLOAD_FAILED"
        );
    }
}

module.exports = {
    sendNeonUserFileAttachment
};