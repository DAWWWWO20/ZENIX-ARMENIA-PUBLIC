"use strict";

const { pipeline } = require("node:stream/promises");

const IMAGE_EXTENSIONS = Object.freeze({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp"
});

function isMissingObject(error) {
    return (
        error?.name === "NoSuchKey" ||
        error?.name === "NotFound" ||
        error?.$metadata?.httpStatusCode === 404
    );
}

async function sendNeonImageAttachment({
    req,
    res,
    chatId,
    attachmentId,
    attachment,
    classification,
    imageStorage
}) {
    const expectedExtension = IMAGE_EXTENSIONS[attachment?.mimeType];

    if (
        !/^USER_\d{3,}$/.test(req.user?.userId || "") ||
        !imageStorage ||
        typeof imageStorage.getImage !== "function"
    ) {
        return res.status(503).json({
            success: false,
            error: "ATTACHMENT_STORAGE_NOT_CONFIGURED"
        });
    }

    if (
        attachment?.kind !== "image" ||
        !expectedExtension ||
        classification?.kind !== "image" ||
        classification?.extension !== expectedExtension
    ) {
        return res.status(503).json({
            success: false,
            error: "ATTACHMENT_STORAGE_NOT_CONFIGURED"
        });
    }

    let downloaded;

    try {
        downloaded = await imageStorage.getImage({
            userId: req.user.userId,
            chatId,
            attachmentId,
            mimeType: attachment.mimeType,
            expectedSize: attachment.size
        });
    } catch (error) {
        if (isMissingObject(error)) {
            return res.status(404).json({
                success: false,
                error: "ATTACHMENT_NOT_FOUND"
            });
        }

        throw error;
    }

    if (
        !downloaded ||
        downloaded.size !== attachment.size ||
        downloaded.mimeType !== attachment.mimeType ||
        typeof downloaded.body?.pipe !== "function"
    ) {
        downloaded?.body?.destroy?.();

        return res.status(404).json({
            success: false,
            error: "ATTACHMENT_NOT_FOUND"
        });
    }

    res.setHeader("Content-Type", attachment.mimeType);
    res.setHeader("Content-Length", String(attachment.size));
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");

    try {
        await pipeline(downloaded.body, res);
    } catch (error) {
        console.error("ZENIX NEON IMAGE DOWNLOAD ERROR:", error.message);

        if (!res.destroyed) {
            res.destroy();
        }
    }
}

module.exports = {
    sendNeonImageAttachment
};