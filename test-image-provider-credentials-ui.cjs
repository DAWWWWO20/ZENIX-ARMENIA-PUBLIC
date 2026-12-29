"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = file => fs.readFileSync(path.join(root, file), "utf8");

const html = read("index.html");
const js = read("cods.js");
const css = read("style.css");
const cloudflareModule = js.slice(
    js.indexOf("// ZENIX CLOUDFLARE CREDENTIAL SETTINGS")
);

const languageFiles = [
    "ZENIX-LANGUAGE/languages/hy.js",
    "ZENIX-LANGUAGE/languages/en.js",
    "ZENIX-LANGUAGE/languages/ru.js"
];

test("Cloudflare settings card is part of the existing settings page", () => {
    assert.match(html, /id="cloudflareCredentialsCard"/);
    assert.match(html, /id="cloudflareCredentialsForm"/);
});

test("Account ID and API Token have constrained input types", () => {
    assert.match(html, /id="cloudflareAccountId"[\s\S]*?type="text"/);
    assert.match(html, /id="cloudflareAccountId"[\s\S]*?pattern="\[A-Fa-f0-9\]\{32\}"/);
    assert.match(html, /id="cloudflareApiToken"[\s\S]*?type="password"/);
    assert.match(html, /id="cloudflareApiToken"[\s\S]*?autocomplete="new-password"/);
});

test("UI exposes status, save and delete controls", () => {
    assert.match(html, /id="cloudflareCredentialsStatus"/);
    assert.match(html, /id="cloudflareCredentialsSave"/);
    assert.match(html, /id="cloudflareCredentialsDelete"/);
});

test("Frontend uses authenticated GET, PUT and DELETE requests", () => {
    assert.match(cloudflareModule, /requestJson\(endpoint, "GET"\)/);
    assert.match(cloudflareModule, /"PUT"/);
    assert.match(cloudflareModule, /"DELETE"/);
    assert.match(cloudflareModule, /"Authorization": "Bearer " \+ token/);
});

test("Credentials are sent as the backend expects", () => {
    assert.match(cloudflareModule, /credentials:\s*\{\s*accountId,\s*apiToken/s);
    assert.match(cloudflareModule, /cloudflare_flux/);
});

test("API Token is cleared after successful save", () => {
    assert.match(cloudflareModule, /apiTokenInput\.value = ""/);
});

test("Credential settings do not persist secrets in browser storage", () => {
    assert.doesNotMatch(cloudflareModule, /localStorage|sessionStorage/);
});

test("All three languages contain the Cloudflare settings translations", () => {
    const keys = [
        "cloudflareTitle",
        "cloudflareDescription",
        "cloudflareAccountId",
        "cloudflareApiToken",
        "cloudflareSave",
        "cloudflareDelete",
        "cloudflareStatusConfigured",
        "cloudflareStatusMissing",
        "cloudflareLoginRequired",
        "cloudflareOnlineRequired"
    ];

    for (const file of languageFiles) {
        const content = read(file);
        for (const key of keys) {
            assert.match(content, new RegExp("\\b" + key + "\\s*:"),
                `${file} is missing ${key}`);
        }
    }
});

test("Status changes when the interface language changes", () => {
    assert.match(cloudflareModule, /zenix:languageChanged/);
    assert.match(cloudflareModule, /window\.ZENIX_T/);
});

test("Cloudflare form has responsive and light-theme styling", () => {
    assert.match(css, /\.zenix-cloudflare-fields/);
    assert.match(css, /@media \(max-width: 640px\)/);
    assert.match(css, /html\[data-theme="light"\] \.zenix-cloudflare-field input/);
});

test("Provider status reads the API response array by providerId", () => {
    assert.match(cloudflareModule, /Array\.isArray\(result\.providers\)/);
    assert.match(cloudflareModule, /result\.providers\.find/);
    assert.match(cloudflareModule, /provider\?\.providerId === "cloudflare_flux"/);
    assert.match(cloudflareModule, /providerStatus\?\.configured/);
});