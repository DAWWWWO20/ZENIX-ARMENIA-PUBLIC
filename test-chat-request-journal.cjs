"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    claimChatRequest
} = require("./chat-request-journal");

async function createFixture(t) {
    const root = await fsp.mkdtemp(
        path.join(os.tmpdir(), "zenix-chat-journal-")
    );

    const usersDirectory = path.join(root, "users");

    await fsp.mkdir(usersDirectory, {
        recursive: false,
        mode: 0o700
    });

    t.after(async () => {
        await fsp.rm(root, {
            recursive: true,
            force: true
        });
    });

    return {
        root,
        usersDirectory
    };
}

function makeOptions(usersDirectory, userId) {
    const messageText = "Journal directory integration test";

    return {
        usersDirectory,
        userId,
        chatId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
        messageText,
        history: [
            {
                role: "user",
                text: messageText
            }
        ],
        files: []
    };
}

test("missing user directory is safely created and request is claimed", async t => {
    const fixture = await createFixture(t);
    const options = makeOptions(
        fixture.usersDirectory,
        "USER_001"
    );

    const userDirectory = path.join(
        fixture.usersDirectory,
        options.userId
    );

    assert.equal(fs.existsSync(userDirectory), false);

    const result = await claimChatRequest(options);

    assert.equal(result.created, true);
    assert.equal(result.status, "CREATED");
    assert.equal(result.record.phase, "CLAIMED");

    const userInfo = await fsp.lstat(userDirectory);

    assert.equal(userInfo.isDirectory(), true);
    assert.equal(userInfo.isSymbolicLink(), false);

    const requestDirectory = path.join(
        userDirectory,
        "chat-requests"
    );

    const requestInfo = await fsp.lstat(requestDirectory);

    assert.equal(requestInfo.isDirectory(), true);
    assert.equal(requestInfo.isSymbolicLink(), false);

    const journalPath = path.join(
        requestDirectory,
        options.requestId + ".json"
    );

    const journalInfo = await fsp.lstat(journalPath);

    assert.equal(journalInfo.isFile(), true);

    const replay = await claimChatRequest(options);

    assert.equal(replay.created, false);
    assert.equal(replay.record.requestId, options.requestId);
    assert.equal(replay.record.phase, "CLAIMED");
});

test("existing real user directory remains usable", async t => {
    const fixture = await createFixture(t);
    const options = makeOptions(
        fixture.usersDirectory,
        "USER_002"
    );

    const userDirectory = path.join(
        fixture.usersDirectory,
        options.userId
    );

    await fsp.mkdir(userDirectory, {
        recursive: false,
        mode: 0o700
    });

    const result = await claimChatRequest(options);

    assert.equal(result.created, true);
    assert.equal(result.record.userId, "USER_002");

    const info = await fsp.lstat(userDirectory);

    assert.equal(info.isDirectory(), true);
    assert.equal(info.isSymbolicLink(), false);
});

test("symbolic user directory is rejected", async t => {
    const fixture = await createFixture(t);

    const outsideDirectory = path.join(
        fixture.root,
        "outside"
    );

    const userDirectory = path.join(
        fixture.usersDirectory,
        "USER_003"
    );

    await fsp.mkdir(outsideDirectory, {
        recursive: false,
        mode: 0o700
    });

    try {
        await fsp.symlink(
            outsideDirectory,
            userDirectory,
            process.platform === "win32" ? "junction" : "dir"
        );
    } catch (error) {
        const unsupported = [
            "EPERM",
            "EACCES",
            "ENOTSUP",
            "EOPNOTSUPP"
        ].includes(error.code);

        if (unsupported) {
            t.skip(
                "Environment does not permit creating directory symlinks: " +
                error.code
            );
            return;
        }

        throw error;
    }

    const options = makeOptions(
        fixture.usersDirectory,
        "USER_003"
    );

    await assert.rejects(
        () => claimChatRequest(options),
        error =>
            error &&
            error.code === "CHAT_REQUEST_USER_DIRECTORY_INVALID"
    );

    assert.equal(
        fs.existsSync(
            path.join(outsideDirectory, "chat-requests")
        ),
        false
    );
});
