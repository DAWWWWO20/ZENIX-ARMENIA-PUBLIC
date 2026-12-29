"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const root = __dirname;
const cods = fs.readFileSync(path.join(root, "cods.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "style.css"), "utf8");

function extractUpdateFunction() {
    const startMarker = "function updateImageGenerationUI() {";
    const endMarker = "\nfunction dismissPendingImageGeneration()";

    const start = cods.indexOf(startMarker);

    assert.notEqual(start, -1, "updateImageGenerationUI must exist");

    const end = cods.indexOf(endMarker, start);

    assert.notEqual(end, -1, "image generation UI function boundary must exist");

    return cods.slice(start, end);
}

function createHarness(record, notice = "") {
    const classes = new Set();
    const attributes = {};
    const statusMessage = { textContent: "" };

    const status = {
        hidden: true,
        classList: {
            toggle(name, enabled) {
                if (enabled) classes.add(name);
                else classes.delete(name);
            }
        },
        setAttribute(name, value) {
            attributes[name] = value;
        },
        querySelector(selector) {
            assert.equal(
                selector,
                ".zenix-image-generation-status__message"
            );
            return statusMessage;
        }
    };

    const button = {
        disabled: false,
        title: "",
        attributes: {},
        setAttribute(name, value) {
            this.attributes[name] = value;
        }
    };

    const label = { textContent: "" };
    const dismiss = { hidden: true, textContent: "" };

    const translations = {
        imageGenerate: "Նկար ստեղծել",
        imageCheck: "Ստուգել վիճակը",
        imageGenerating: "Նկարը ստեղծվում է...",
        imageInProgress:
            "Նկարի ստեղծումն ընթացքի մեջ է։ Կրկին ստուգելիս կօգտագործվի նույն հարցումը։",
        imageNetwork:
            "Կապի խնդիր կա։ Կրկին փորձելիս կօգտագործվի նույն հարցման համարը։",
        imageReturnToChat: "Վերադարձիր սկզբնական զրույցին։",
        imageDismiss: "Մաքրել սպասող հարցումը"
    };

    const context = {
        imageGenerationBtn: button,
        imageGenerationButtonLabel: label,
        imageGenerationStatus: status,
        imageGenerationStatusMessage: statusMessage,
        imageGenerationDismissBtn: dismiss,
        pendingImageGeneration: record,
        imageGenerationNotice: notice,
        sessionId: "chat-001",
        busy: false,
        imageGenerationBusy: false,
        pendingChatRequest: null,
        input: { value: "Test image prompt" },
        getImageGenerationText(key, fallback) {
            return translations[key] || fallback;
        },
        classes,
        attributes,
        statusMessage,
        status,
        button,
        label,
        dismiss
    };

    const source = extractUpdateFunction() +
        "\nthis.updateImageGenerationUI = updateImageGenerationUI;";

    vm.runInNewContext(source, context, {
        filename: "cods.js:image-generation-ui"
    });

    return context;
}

test("SUBMITTING displays the animated generation card", () => {
    const record = {
        chatId: "chat-001",
        requestId: "request-001",
        status: "SUBMITTING"
    };

    const ui = createHarness(record);
    ui.updateImageGenerationUI();

    assert.equal(ui.status.hidden, false);
    assert.equal(ui.statusMessage.textContent, "Նկարը ստեղծվում է...");
    assert.equal(ui.classes.has("is-generating"), true);
    assert.equal(ui.attributes["aria-busy"], "true");
    assert.equal(ui.button.title, "Ստուգել վիճակը");
});

test("IN_PROGRESS replaces text in the same status element", () => {
    const record = {
        chatId: "chat-001",
        requestId: "request-002",
        status: "SUBMITTING"
    };

    const ui = createHarness(record);

    ui.updateImageGenerationUI();

    const originalMessageElement = ui.statusMessage;

    record.status = "IN_PROGRESS";
    ui.updateImageGenerationUI();

    assert.equal(ui.statusMessage, originalMessageElement);
    assert.equal(
        ui.statusMessage.textContent,
        "Նկարի ստեղծումն ընթացքի մեջ է։ Կրկին ստուգելիս կօգտագործվի նույն հարցումը։"
    );
    assert.equal(ui.classes.has("is-generating"), true);
    assert.equal(ui.attributes["aria-busy"], "true");
});

test("UNKNOWN state does not show the generation animation", () => {
    const record = {
        chatId: "chat-001",
        requestId: "request-003",
        status: "UNKNOWN"
    };

    const ui = createHarness(record);
    ui.updateImageGenerationUI();

    assert.equal(ui.status.hidden, false);
    assert.match(ui.statusMessage.textContent, /Կապի խնդիր/);
    assert.equal(ui.classes.has("is-generating"), false);
    assert.equal(ui.attributes["aria-busy"], "false");
});

test("ordinary notice does not activate generation animation", () => {
    const ui = createHarness(
        null,
        "Նկար ստեղծելու ծառայությունն այս պահին հասանելի չէ։"
    );

    ui.updateImageGenerationUI();

    assert.equal(ui.status.hidden, false);
    assert.match(ui.statusMessage.textContent, /հասանելի չէ/);
    assert.equal(ui.classes.has("is-generating"), false);
    assert.equal(ui.attributes["aria-busy"], "false");
});

test("empty notice hides the status card", () => {
    const ui = createHarness(null, "");

    ui.updateImageGenerationUI();

    assert.equal(ui.status.hidden, true);
    assert.equal(ui.classes.has("is-generating"), false);
});

test("request belonging to another chat cannot activate animation", () => {
    const record = {
        chatId: "another-chat",
        requestId: "request-004",
        status: "IN_PROGRESS"
    };

    const ui = createHarness(record);
    ui.updateImageGenerationUI();

    assert.equal(ui.status.hidden, false);
    assert.equal(ui.classes.has("is-generating"), false);
    assert.equal(ui.button.disabled, true);
    assert.match(ui.statusMessage.textContent, /սկզբնական զրույց/);
});

test("HTML contains one accessible status card with all visual elements", () => {
    const occurrences = html.match(/id="imageGenerationStatus"/g) || [];

    assert.equal(occurrences.length, 1);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /zenix-image-generation-status__spinner/);
    assert.match(html, /zenix-image-generation-status__message/);
    assert.match(html, /zenix-image-generation-status__brand/);
});

test("CSS contains the blue animated state and reduced-motion fallback", () => {
    const start = css.indexOf(".zenix-image-generation-status {");
    const end = css.indexOf(
        ".zenix-image-generation-dismiss {",
        start
    );

    assert.notEqual(start, -1);
    assert.notEqual(end, -1);

    const statusCss = css.slice(start, end);

    assert.match(statusCss, /\.zenix-image-generation-status\.is-generating/);
    assert.match(statusCss, /zenix-image-status-spin/);
    assert.match(statusCss, /zenix-image-status-glow/);
    assert.match(statusCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    let depth = 0;
    let state = "normal";
    let escaped = false;

    for (let i = 0; i < statusCss.length; i++) {
        const ch = statusCss[i];
        const next = statusCss[i + 1];

        if (state === "comment") {
            if (ch === "*" && next === "/") {
                state = "normal";
                i++;
            }
            continue;
        }

        if (state === "single" || state === "double") {
            if (escaped) {
                escaped = false;
                continue;
            }

            if (ch === "\\") {
                escaped = true;
                continue;
            }

            if (
                (state === "single" && ch === "'") ||
                (state === "double" && ch === '"')
            ) {
                state = "normal";
            }
            continue;
        }

        if (ch === "/" && next === "*") {
            state = "comment";
            i++;
        } else if (ch === "'") {
            state = "single";
        } else if (ch === '"') {
            state = "double";
        } else if (ch === "{") {
            depth++;
        } else if (ch === "}") {
            depth--;
            assert.ok(depth >= 0, "CSS closing brace has no opening brace");
        }
    }

    assert.equal(state, "normal", "CSS comment or string must be closed");
    assert.equal(depth, 0, "CSS braces must be balanced");
});