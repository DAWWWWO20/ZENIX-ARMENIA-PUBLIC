"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "style.css"), "utf8");

const layoutMarker = "/* ZENIX MOBILE CHAT GRID TOOLBAR */";
const wrapMarker = "/* ZENIX MOBILE CHAT INPUT TEXT WRAPPING 2026-12 */";
const scrollbarMarker = "/* ZENIX MOBILE CHAT SCROLLBAR FINAL */";

const layoutStart = css.indexOf(layoutMarker);
const layoutEnd = css.indexOf(scrollbarMarker, layoutStart);
const wrapStart = css.indexOf(wrapMarker);

assert.notEqual(layoutStart, -1);
assert.notEqual(layoutEnd, -1);
assert.notEqual(wrapStart, -1);

const layout = css.slice(layoutStart, layoutEnd);
const wrapping = css.slice(wrapStart);

test("Mobile chat preserves the seven-column local grid", () => {
    assert.match(layout, /grid-template-columns:\s*44px 44px 44px minmax\(0,\s*1fr\) minmax\(0,\s*1fr\) minmax\(0,\s*1fr\) 44px !important/);
    assert.match(layout, /grid-template-rows:\s*auto auto 44px auto auto !important/);
});

test("Image toolbar occupies its own full-width row", () => {
    const start = layout.indexOf("#imageGenerationToolbar {");
    assert.notEqual(start, -1);
    const end = layout.indexOf("}", start);
    const rule = layout.slice(start, end + 1);

    assert.match(rule, /grid-column:\s*1\s*\/\s*-1 !important/);
    assert.match(rule, /grid-row:\s*2 !important/);
});

test("Mobile toolbar controls stay on row three", () => {
    for (const id of ["attachBtn", "armenianTranslitBtn", "voiceBtn"]) {
        const start = layout.indexOf(`#${id} {`);
        assert.notEqual(start, -1, `${id} rule must exist`);

        const end = layout.indexOf("}", start);
        const rule = layout.slice(start, end + 1);

        assert.match(rule, /grid-row:\s*3(?:\s|;)/);
    }
});

test("Attachment preview stays on row four", () => {
    const start = layout.indexOf("#chatAttachmentPreview {");
    assert.notEqual(start, -1);
    const end = layout.indexOf("}", start);

    assert.match(layout.slice(start, end + 1), /grid-row:\s*4/);
});

test("Textarea and send button retain the local bottom-row positions", () => {
    const inputStart = layout.indexOf("#userInput {");
    const sendStart = layout.indexOf("#sendBtn {");

    assert.notEqual(inputStart, -1);
    assert.notEqual(sendStart, -1);

    const inputEnd = layout.indexOf("}", inputStart);
    const sendEnd = layout.indexOf("}", sendStart);

    assert.match(layout.slice(inputStart, inputEnd + 1), /grid-column:\s*1\s*\/\s*7 !important/);
    assert.match(layout.slice(inputStart, inputEnd + 1), /grid-row:\s*5/);
    assert.match(layout.slice(sendStart, sendEnd + 1), /grid-column:\s*7/);
    assert.match(layout.slice(sendStart, sendEnd + 1), /grid-row:\s*5/);
});

test("Mobile textarea is explicitly horizontal", () => {
    assert.match(wrapping, /writing-mode:\s*horizontal-tb !important/);
    assert.match(wrapping, /text-orientation:\s*mixed !important/);
    assert.match(wrapping, /direction:\s*ltr !important/);
});

test("Mobile text wraps by words", () => {
    assert.match(wrapping, /white-space:\s*pre-wrap !important/);
    assert.match(wrapping, /word-break:\s*normal !important/);
    assert.match(wrapping, /overflow-wrap:\s*break-word !important/);
});

test("Text wrapping fix is restricted to mobile screens", () => {
    assert.match(wrapping, /^\/\* ZENIX MOBILE CHAT INPUT TEXT WRAPPING 2026-12 \*\/\s*@media \(max-width: 750px\)/);
});

test("Desktop composer remains separate", () => {
    assert.match(css, /\/\* ZENIX PC MULTILINE COMPOSER LAYOUT \*\/\s*@media \(min-width: 751px\)/);
});
