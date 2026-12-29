// ==========================================
// ZENIX CONFIG
// ==========================================

const API_URL =
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
        ? window.location.origin
        : "https://zenixorg-test.onrender.com";
        let ZENIX_VOICE_INPUT_ENABLED = true;
        let ZENIX_VOICE_OUTPUT_ENABLED = true;

const robot = document.getElementById("robot");
const mouth = document.querySelector(".robot-mouth");

const input = document.getElementById("userInput");

function resizeChatInput() {
    if (!input || input.tagName !== "TEXTAREA") return;

    const isMobile = window.matchMedia("(max-width: 750px)").matches;

    input.style.height = "auto";

    const contentHeight = input.scrollHeight;
    const minHeight = isMobile ? 48 : 53;
    const maxHeight = isMobile ? 128 : 160;

    const nextHeight = Math.min(
        maxHeight,
        Math.max(minHeight, contentHeight)
    );

    input.style.height = nextHeight + "px";
    input.style.overflowY =
        contentHeight > maxHeight ? "auto" : "hidden";
}

if (input) {
    input.addEventListener("input", resizeChatInput);
    window.addEventListener("resize", resizeChatInput, { passive: true });
    resizeChatInput();
}
const sendBtn = document.getElementById("sendBtn");
const armenianTranslitBtn = document.getElementById("armenianTranslitBtn");

let armenianTransliterationEnabled = false;

function updateArmenianTransliterationAvailability() {
    if (!armenianTranslitBtn) return;

    const isArmenianLanguage =
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() === "hy";

    if (!isArmenianLanguage) {
        armenianTransliterationEnabled = false;
        armenianTranslitBtn.classList.remove("is-active");
        armenianTranslitBtn.setAttribute("aria-pressed", "false");
    }

    armenianTranslitBtn.disabled = !isArmenianLanguage;

    armenianTranslitBtn.setAttribute(
        "aria-disabled",
        String(!isArmenianLanguage)
    );
}

if (armenianTranslitBtn) {
    armenianTranslitBtn.addEventListener("click", () => {
        if (armenianTranslitBtn.disabled) return;

        armenianTransliterationEnabled =
            !armenianTransliterationEnabled;

        armenianTranslitBtn.classList.toggle(
            "is-active",
            armenianTransliterationEnabled
        );

        armenianTranslitBtn.setAttribute(
            "aria-pressed",
            String(armenianTransliterationEnabled)
        );
    });

    window.addEventListener(
        "zenix:languageChanged",
        updateArmenianTransliterationAvailability
    );

    updateArmenianTransliterationAvailability();
}
// ==========================================
// ZENIX CHAT ELEMENTS
// ==========================================

const newChatBtn = document.getElementById("newChatBtn");
const chatList = document.getElementById("chatList");
const chatEmptyState = document.getElementById("chatEmptyState");
const chatSearchInput = document.getElementById("chatSearchInput");
const voiceBtn = document.getElementById("voiceBtn");
const messages = document.getElementById("messages");

// ZENIX CHAT ATTACHMENTS
const attachBtn = document.getElementById("attachBtn");
const chatFileInput = document.getElementById("chatFileInput");
const chatAttachmentPreview = document.getElementById("chatAttachmentPreview");

let zenixSelectedChatFiles = [];


let zenixChatUploadPlanCache = null;
let zenixChatUploadPlanCacheAt = 0;
let zenixChatUploadPlanPromise = null;

const ZENIX_CHAT_UPLOAD_PLAN_CACHE_MS = 30000;
const ZENIX_CHAT_UPLOAD_REQUEST_OVERHEAD_BYTES = 16 * 1024 * 1024;

async function getZenixChatUploadPlan(forceRefresh = false) {
    if (
        !forceRefresh &&
        zenixChatUploadPlanCache &&
        Date.now() - zenixChatUploadPlanCacheAt <
            ZENIX_CHAT_UPLOAD_PLAN_CACHE_MS
    ) {
        return zenixChatUploadPlanCache;
    }

    if (zenixChatUploadPlanPromise) {
        return zenixChatUploadPlanPromise;
    }

    zenixChatUploadPlanPromise = (async () => {
        const token = getAuthToken();

        const response = await fetch(API_URL + "/api/plan", {
            method: "GET",
            headers: {
                "Authorization": "Bearer " + token,
                "Accept": "application/json"
            },
            cache: "no-store"
        });

        const responseText = await response.text();

        let result = null;

        try {
            result = responseText
                ? JSON.parse(responseText)
                : null;
        } catch {
            throw new Error("PLAN_API_INVALID_JSON");
        }

        if (response.status === 401) {
            throw new Error("AUTH_REQUIRED");
        }

        if (!response.ok) {
            throw new Error(
                result?.error || "PLAN_API_HTTP_" + response.status
            );
        }

        const plan = result?.plan;
        const limits = plan?.attachments;

        const validPlanCode = [
            "FREE",
            "PRO",
            "ULTRA"
        ].includes(
            String(plan?.planCode || "").trim().toUpperCase()
        );

        if (
            result?.success !== true ||
            !validPlanCode ||
            !limits ||
            !Number.isSafeInteger(limits.perMessage) ||
            limits.perMessage < 1 ||
            limits.perMessage > 20 ||
            !Number.isSafeInteger(limits.maxFileBytes) ||
            limits.maxFileBytes < 1 ||
            !Number.isSafeInteger(limits.maxVideoBytes) ||
            limits.maxVideoBytes < limits.maxFileBytes ||
            !Number.isSafeInteger(limits.maxRequestBytes) ||
            limits.maxRequestBytes < limits.maxVideoBytes
        ) {
            throw new Error("PLAN_ATTACHMENT_LIMITS_INVALID");
        }

        zenixChatUploadPlanCache = plan;
        zenixChatUploadPlanCacheAt = Date.now();

        return plan;
    })();

    const currentRequest = zenixChatUploadPlanPromise;

    try {
        return await currentRequest;
    } finally {
        if (zenixChatUploadPlanPromise === currentRequest) {
            zenixChatUploadPlanPromise = null;
        }
    }
}

function getZenixChatUploadErrorMessage(
    errorCode,
    plan = zenixChatUploadPlanCache,
    files = []
) {
    const language = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
    ).slice(0, 2).toLowerCase();

    const messages = {
        hy: {
            video: "\u{54f}\u{565}\u{57d}\u{561}\u{576}\u{575}\u{578}\u{582}\u{569}\u{568} \u{570}\u{576}\u{561}\u{580}\u{561}\u{57e}\u{578}\u{580} \u{579}\u{567} \u{578}\u{582}\u{572}\u{561}\u{580}\u{56f}\u{565}\u{56c}, \u{584}\u{561}\u{576}\u{56b} \u{578}\u{580} \u{564}\u{580}\u{561} \u{579}\u{561}\u{583}\u{568} \u{563}\u{565}\u{580}\u{561}\u{566}\u{561}\u{576}\u{581}\u{578}\u{582}\u{574} \u{567} {limit} \u{544}\u{532} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{579}\u{561}\u{583}\u{568} {plan} \u{57a}\u{56c}\u{561}\u{576}\u{578}\u{582}\u{574}\u{589}։ \u{538}\u{576}\u{57f}\u{580}\u{565}\u{584} \u{574}\u{56b}\u{576}\u{579}\u{587} {limit} \u{544}\u{532} \u{579}\u{561}\u{583}\u{578}\u{57e} \u{57f}\u{565}\u{57d}\u{561}\u{576}\u{575}\u{578}\u{582}\u{569}\u{589}։",
            file: "\u{556}\u{561}\u{575}\u{56c}\u{56b} \u{579}\u{561}\u{583}\u{568} \u{563}\u{565}\u{580}\u{561}\u{566}\u{561}\u{576}\u{581}\u{578}\u{582}\u{574} \u{567} {limit} \u{544}\u{532} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{579}\u{561}\u{583}\u{568} {plan} \u{57a}\u{56c}\u{561}\u{576}\u{578}\u{582}\u{574}\u{589}։ \u{538}\u{576}\u{57f}\u{580}\u{565}\u{584} \u{561}\u{57e}\u{565}\u{56c}\u{56b} \u{583}\u{578}\u{584}\u{580} \u{586}\u{561}\u{575}\u{56c}։",
            request: "\u{53f}\u{581}\u{57e}\u{561}\u{56e} \u{586}\u{561}\u{575}\u{56c}\u{565}\u{580}\u{56b} \u{568}\u{576}\u{564}\u{570}\u{561}\u{576}\u{578}\u{582}\u{580} \u{579}\u{561}\u{583}\u{568} \u{563}\u{565}\u{580}\u{561}\u{566}\u{561}\u{576}\u{581}\u{578}\u{582}\u{574} \u{567} {limit} \u{544}\u{532} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{579}\u{561}\u{583}\u{568} {plan} \u{57a}\u{56c}\u{561}\u{576}\u{578}\u{582}\u{574}\u{589}։ \u{540}\u{565}\u{57c}\u{561}\u{581}\u{580}\u{565}\u{584} \u{578}\u{580}\u{578}\u{577} \u{586}\u{561}\u{575}\u{56c}\u{56f}\u{561}\u{574} \u{568}\u{576}\u{57f}\u{580}\u{565}\u{584} \u{561}\u{57e}\u{565}\u{56c}\u{56b} \u{583}\u{578}\u{584}\u{580} \u{586}\u{561}\u{575}\u{56c}\u{565}\u{580}։",
            usage: "\u{555}\u{563}\u{57f}\u{561}\u{563}\u{578}\u{580}\u{56e}\u{574}\u{561}\u{576} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{579}\u{561}\u{583}\u{568} \u{57d}\u{57a}\u{561}\u{57c}\u{57e}\u{565}\u{56c} \u{567}\u{589}։ \u{53d}\u{576}\u{564}\u{580}\u{578}\u{582}\u{574} \u{565}\u{576}\u{584} \u{583}\u{578}\u{580}\u{571}\u{565}\u{56c} \u{561}\u{57e}\u{565}\u{56c}\u{56b} \u{578}\u{582}\u{577}\u{589}։",
            duration: "\u{54f}\u{565}\u{57d}\u{561}\u{576}\u{575}\u{578}\u{582}\u{569}\u{56b} \u{57f}\u{587}\u{578}\u{572}\u{578}\u{582}\u{569}\u{575}\u{578}\u{582}\u{576}\u{568} \u{563}\u{565}\u{580}\u{561}\u{566}\u{561}\u{576}\u{581}\u{578}\u{582}\u{574} \u{567} {limit} \u{57e}\u{561}\u{575}\u{580}\u{56f}\u{575}\u{561}\u{576}\u{56b} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{579}\u{561}\u{583}\u{568} {plan} \u{57a}\u{56c}\u{561}\u{576}\u{578}\u{582}\u{574}\u{589}։",
            auth: "\u{544}\u{578}\u{582}\u{57f}\u{584}\u{56b} \u{57d}\u{565}\u{561}\u{576}\u{57d}\u{568} \u{561}\u{57e}\u{561}\u{580}\u{57f}\u{57e}\u{565}\u{56c} \u{567}\u{589}։ \u{53d}\u{576}\u{564}\u{580}\u{578}\u{582}\u{574} \u{565}\u{576}\u{584} \u{56f}\u{580}\u{56f}\u{56b}\u{576} \u{574}\u{578}\u{582}\u{57f}\u{584} \u{563}\u{578}\u{580}\u{56e}\u{565}\u{56c}։",
            plan: "\u{54c}\u{561}\u{576}\u{578}\u{582}\u{574} \u{57d}\u{561}\u{570}\u{574}\u{561}\u{576}\u{561}\u{583}\u{568} \u{57d}\u{57f}\u{578}\u{582}\u{563}\u{565}\u{56c}։ \u{53d}\u{576}\u{564}\u{580}\u{578}\u{582}\u{574} \u{565}\u{576}\u{584} \u{57d}\u{57a}\u{561}\u{581}\u{565}\u{56c} \u{566}\u{56b}\u{56c}\u{565}\u{580}\u{56b} \u{578}\u{582}\u{57f}\u{580}\u{578}\u{582}\u{574}\u{568}։",
            count: "\u{554}\u{576}\u{568} \u{57f}\u{561}\u{580}\u{567}\u{561}\u{56f}\u{578}\u{582}\u{574} \u{56f}\u{561}\u{580}\u{565}\u{56c}\u{56b} \u{567}\u{589} \u{56f}\u{581}\u{561}\u{563}\u{565}\u{56c} \u{576}\u{57e}\u{561}\u{566}\u{561}\u{563}\u{578}\u{582}\u{575}\u{561}\u{576} {limit} \u{586}\u{561}\u{575}\u{56c}\u{57f}։",
            unsupported: "\u{54c}\u{565}\u{580}\u{561}\u{57c}\u{578}\u{582}\u{574} \u{446}\u{56b}\u{56c}\u{565}\u{580}\u{56b} \u{442}\u{578}\u{582}\u{569}\u{56c}\u{561}\u{57f}\u{580}\u{565}\u{56c}\u{56b} \u{57b}\u{565}\u{57e}\u{561}\u{588}\u{578}\u{580}\u{57e}\u{565}\u{56c} \u{56f}\u{566}\u{56b}\u{56c}\u{565}\u{580}\u{589}։",
            generic: "\u{53f}\u{576}\u{565}\u{580}\u{565}\u{584}, \u{570}\u{561}\u{572}\u{578}\u{580}\u{564}\u{561}\u{563}\u{580}\u{578}\u{582}\u{569}\u{575}\u{578}\u{582}\u{576}\u{576} \u{578}\u{582}\u{572}\u{561}\u{580}\u{56f}\u{565}\u{56c}\u{56b}\u{57d} \u{57d}\u{56d}\u{561}\u{56c} \u{561}\u{57c}\u{561}\u{57b}\u{561}\u{581}\u{561}\u{57e}\u{589}։ \u{553}\u{578}\u{580}\u{571}\u{565}\u{584} \u{56f}\u{580}\u{56f}\u{56b}\u{576}\u{589}։"
        },
        en: {
            video: "The video cannot be uploaded because it exceeds the {limit} MB limit of your {plan} plan. Please select a video that is {limit} MB or smaller.",
            file: "The file exceeds the {limit} MB limit of your {plan} plan. Please select a smaller file.",
            request: "The total size of the attached files exceeds the {limit} MB request limit of your {plan} plan. Remove some files or choose smaller files.",
            usage: "Your usage limit has been reached. Please try again later.",
            duration: "The video exceeds the {limit}-second duration limit of your {plan} plan.",
            auth: "Your session has expired. Please sign in again.",
            plan: "The upload limits could not be verified. Please try again.",
            count: "Your plan allows up to {limit} files per message.",
            unsupported: "Unsupported file types were skipped.",
            generic: "The message could not be sent due to an error. Please try again."
        },
        ru: {
            video: "\u{41d}\u{435} \u{443}\u{434}\u{430}\u{43b}\u{43e}\u{441}\u{44c} \u{43e}\u{442}\u{43f}\u{440}\u{430}\u{432}\u{438}\u{442}\u{44c} \u{432}\u{438}\u{434}\u{435}\u{43e}: \u{435}\u{433}\u{43e} \u{440}\u{430}\u{437}\u{43c}\u{435}\u{440} \u{43f}\u{440}\u{435}\u{432}\u{44b}\u{448}\u{430}\u{435}\u{442} \u{43b}\u{438}\u{43c}\u{438}\u{442} {limit} \u{41c}\u{411} \u{434}\u{43b}\u{44f} \u{442}\u{430}\u{440}\u{438}\u{444}\u{430} {plan}. \u{412}\u{44b}\u{431}\u{435}\u{440}\u{438}\u{442}\u{435} \u{432}\u{438}\u{434}\u{435}\u{43e} \u{440}\u{430}\u{437}\u{43c}\u{435}\u{440}\u{43e}\u{43c} \u{43d}\u{435} \u{431}\u{43e}\u{43b}\u{435}\u{435} {limit} \u{41c}\u{411}.",
            file: "\u{420}\u{430}\u{437}\u{43c}\u{435}\u{440} \u{444}\u{430}\u{439}\u{43b}\u{430} \u{43f}\u{440}\u{435}\u{432}\u{44b}\u{448}\u{430}\u{435}\u{442} \u{43b}\u{438}\u{43c}\u{438}\u{442} {limit} \u{41c}\u{411} \u{434}\u{43b}\u{44f} \u{442}\u{430}\u{440}\u{438}\u{444}\u{430} {plan}. \u{412}\u{44b}\u{431}\u{435}\u{440}\u{438}\u{442}\u{435} \u{444}\u{430}\u{439}\u{43b} \u{43c}\u{435}\u{43d}\u{44c}\u{448}\u{435}\u{433}\u{43e} \u{440}\u{430}\u{437}\u{43c}\u{435}\u{440}\u{430}.",
            request: "\u{41e}\u{431}\u{449}\u{438}\u{439} \u{440}\u{430}\u{437}\u{43c}\u{435}\u{440} \u{43f}\u{440}\u{438}\u{43a}\u{440}\u{435}\u{43f}\u{43b}\u{451}\u{43d}\u{43d}\u{44b}\u{445} \u{444}\u{430}\u{439}\u{43b}\u{43e}\u{432} \u{43f}\u{440}\u{435}\u{432}\u{44b}\u{448}\u{430}\u{435}\u{442} \u{43b}\u{438}\u{43c}\u{438}\u{442} \u{437}\u{430}\u{43f}\u{440}\u{43e}\u{441}\u{430} {limit} \u{41c}\u{411} \u{434}\u{43b}\u{44f} \u{442}\u{430}\u{440}\u{438}\u{444}\u{430} {plan}. \u{423}\u{434}\u{430}\u{43b}\u{438}\u{442}\u{435} \u{447}\u{430}\u{441}\u{442}\u{44c} \u{444}\u{430}\u{439}\u{43b}\u{43e}\u{432} \u{438}\u{43b}\u{438} \u{432}\u{44b}\u{431}\u{435}\u{440}\u{438}\u{442}\u{435} \u{444}\u{430}\u{439}\u{43b}\u{44b} \u{43c}\u{435}\u{43d}\u{44c}\u{448}\u{435}\u{433}\u{43e} \u{440}\u{430}\u{437}\u{43c}\u{435}\u{440}\u{430}.",
            usage: "\u{41b}\u{438}\u{43c}\u{438}\u{442} \u{438}\u{441}\u{43f}\u{43e}\u{43b}\u{44c}\u{437}\u{43e}\u{432}\u{430}\u{43d}\u{438}\u{44f} \u{438}\u{441}\u{447}\u{435}\u{440}\u{43f}\u{430}\u{43d}. \u{41f}\u{43e}\u{436}\u{430}\u{43b}\u{443}\u{439}\u{441}\u{442}\u{430}, \u{43f}\u{43e}\u{43f}\u{440}\u{43e}\u{431}\u{443}\u{439}\u{442}\u{435} \u{43f}\u{43e}\u{437}\u{436}\u{435}.",
            duration: "\u{414}\u{43b}\u{438}\u{442}\u{435}\u{43b}\u{44c}\u{43d}\u{43e}\u{441}\u{442}\u{44c} \u{432}\u{438}\u{434}\u{435}\u{43e} \u{43f}\u{440}\u{435}\u{432}\u{44b}\u{448}\u{430}\u{435}\u{442} \u{43e}\u{433}\u{440}\u{430}\u{43d}\u{438}\u{447}\u{435}\u{43d}\u{438}\u{435} {limit} \u{441}\u{435}\u{43a}\u{443}\u{43d}\u{434} \u{434}\u{43b}\u{44f} \u{442}\u{430}\u{440}\u{438}\u{444}\u{430} {plan}.",
            auth: "\u{421}\u{435}\u{430}\u{43d}\u{441} \u{432}\u{445}\u{43e}\u{434}\u{430} \u{437}\u{430}\u{432}\u{435}\u{440}\u{448}\u{451}\u{43d}. \u{41f}\u{43e}\u{436}\u{430}\u{43b}\u{443}\u{439}\u{441}\u{442}\u{430}, \u{432}\u{43e}\u{439}\u{434}\u{438}\u{442}\u{435} \u{441}\u{43d}\u{43e}\u{432}\u{430}.",
            plan: "\u{41d}\u{435} \u{443}\u{434}\u{430}\u{43b}\u{43e}\u{441}\u{44c} \u{43f}\u{440}\u{43e}\u{432}\u{435}\u{440}\u{438}\u{442}\u{44c} \u{43e}\u{433}\u{440}\u{430}\u{43d}\u{438}\u{447}\u{435}\u{43d}\u{438}\u{44f} \u{437}\u{430}\u{433}\u{440}\u{443}\u{437}\u{43a}\u{438}. \u{41f}\u{43e}\u{43f}\u{440}\u{43e}\u{431}\u{443}\u{439}\u{442}\u{435} \u{441}\u{43d}\u{43e}\u{432}\u{430}.",
            count: "\u{41f}\u{43b}\u{430}\u{43d} \u{440}\u{430}\u{437}\u{440}\u{435}\u{448}\u{430}\u{435}\u{442} \u{43f}\u{440}\u{438}\u{43a}\u{440}\u{435}\u{43f}\u{43b}\u{44f}\u{442}\u{44c} \u{43d}\u{435} \u{431}\u{43e}\u{43b}\u{435}\u{435} {limit} \u{444}\u{430}\u{439}\u{43b}\u{43e}\u{432} \u{432} \u{43e}\u{434}\u{43d}\u{43e}\u{43c} \u{441}\u{43e}\u{43e}\u{431}\u{449}\u{435}\u{43d}\u{438}\u{438}.",
            unsupported: "\u{41d}\u{435}\u{43f}\u{43e}\u{434}\u{434}\u{435}\u{440}\u{436}\u{438}\u{432}\u{430}\u{435}\u{43c}\u{44b}\u{435} \u{442}\u{438}\u{43f}\u{44b} \u{444}\u{430}\u{439}\u{43b}\u{43e}\u{432} \u{43f}\u{440}\u{43e}\u{43f}\u{443}\u{449}\u{435}\u{43d}\u{44b}.",
            generic: "\u{41d}\u{435} \u{443}\u{434}\u{430}\u{43b}\u{43e}\u{441}\u{44c} \u{43e}\u{442}\u{43f}\u{440}\u{430}\u{432}\u{438}\u{442}\u{44c} \u{441}\u{43e}\u{43e}\u{431}\u{449}\u{435}\u{43d}\u{438}\u{435} \u{438}\u{437}-\u{437}\u{430} \u{43e}\u{448}\u{438}\u{431}\u{43a}\u{438}. \u{41f}\u{43e}\u{43f}\u{440}\u{43e}\u{431}\u{443}\u{439}\u{442}\u{435} \u{435}\u{449}\u{451} \u{440}\u{430}\u{437}."
        }
    };

    const text = messages[language] || messages.hy;
    const limits = plan?.attachments || {};
    const planCode = String(plan?.planCode || "").toUpperCase();

    const formatLimit = bytes => {
        if (!Number.isSafeInteger(bytes) || bytes <= 0) return "";
        const mb = bytes / (1024 * 1024);
        return Number.isInteger(mb) ? String(mb) : mb.toFixed(1);
    };

    const fill = (template, limit, selectedPlan = planCode) =>
        template
            .replace(/\{limit\}/g, String(limit))
            .replace(/\{plan\}/g, selectedPlan || "");

    const videoExtensions = new Set([
        "mp4", "webm", "mov", "mpeg", "mpg", "3gp"
    ]);

    const list = Array.isArray(files) ? files : [];

    const oversizedVideo = list.find(file => {
        if (!file || !Number.isSafeInteger(file.size)) return false;
        const extension = String(file.name || "")
            .split(".").pop().toLowerCase();

        return videoExtensions.has(extension) &&
            Number.isSafeInteger(limits.maxVideoBytes) &&
            file.size > limits.maxVideoBytes;
    });

    const oversizedFile = list.find(file =>
        file &&
        Number.isSafeInteger(file.size) &&
        Number.isSafeInteger(limits.maxFileBytes) &&
        file.size > limits.maxFileBytes
    );

    if (
        (errorCode === "FILE_TOO_LARGE" ||
         errorCode === "REQUEST_TOO_LARGE") &&
        oversizedVideo
    ) {
        return fill(
            text.video,
            formatLimit(limits.maxVideoBytes)
        );
    }

    if (errorCode === "FILE_TOO_LARGE") {
        return fill(
            text.file,
            formatLimit(limits.maxFileBytes)
        );
    }

    if (errorCode === "REQUEST_TOO_LARGE") {
        if (oversizedFile) {
            return fill(
                text.file,
                formatLimit(limits.maxFileBytes)
            );
        }

        return fill(
            text.request,
            formatLimit(limits.maxRequestBytes)
        );
    }

    if (
        errorCode === "USAGE_LIMIT_EXCEEDED" ||
        errorCode === "ATTACHMENT_DAILY_LIMIT_EXCEEDED"
    ) {
        return text.usage;
    }

    if (errorCode === "VIDEO_DURATION_LIMIT_EXCEEDED") {
        return fill(
            text.duration,
            String(limits.maxVideoDurationSeconds || "")
        );
    }

    if (errorCode === "AUTH_REQUIRED") {
        return text.auth;
    }

    if (
        errorCode === "PLAN_LIMITS_UNAVAILABLE" ||
        errorCode === "PLAN_ATTACHMENT_LIMITS_INVALID" ||
        errorCode === "PLAN_API_INVALID_JSON" ||
        errorCode.startsWith("PLAN_API_HTTP_")
    ) {
        return text.plan;
    }

    return text.generic;
}


function isSupportedChatFile(file) {
    const extension = file.name.split(".").pop().toLowerCase();

    const allowedExtensions = new Set([
        "jpg", "jpeg", "png", "webp", "heic", "heif",
        "pdf", "txt",
        "mp4", "webm", "mov", "mpeg", "mpg", "3gp"
    ]);

    const allowedTypes = new Set([
        "image/jpeg", "image/png", "image/webp",
        "image/heic", "image/heif",
        "application/pdf", "text/plain",
        "video/mp4", "video/webm",
        "video/quicktime", "video/mpeg", "video/3gpp"
    ]);

    return allowedTypes.has(file.type.toLowerCase()) ||
        allowedExtensions.has(extension);
}

function formatChatFileSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) {
        return (bytes / 1024).toFixed(1) + " KB";
    }

    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function renderChatAttachmentPreview(statusMessage = "") {
    if (!chatAttachmentPreview) return;

    chatAttachmentPreview.replaceChildren();

    if (
        zenixSelectedChatFiles.length === 0 &&
        !statusMessage
    ) {
        chatAttachmentPreview.hidden = true;
        return;
    }

    chatAttachmentPreview.hidden = false;

    if (zenixSelectedChatFiles.length > 0) {
        const heading = document.createElement("div");
        heading.className = "zenix-attachment-heading";
        heading.textContent =
            "Կցված ֆայլեր (" + zenixSelectedChatFiles.length + ")";

        chatAttachmentPreview.appendChild(heading);

        const list = document.createElement("div");
        list.className = "zenix-attachment-list";

        zenixSelectedChatFiles.forEach((item, index) => {
            const file = item.file;
            const extension = file.name.split(".").pop().toLowerCase();

            const card = document.createElement("div");
            card.className = "zenix-attachment-item";

            const media = document.createElement("div");
            media.className = "zenix-attachment-media";

            if (item.url && item.kind === "image") {
                const image = document.createElement("img");
                image.src = item.url;
                image.alt = file.name;
             image.loading = /^generated-image-/i.test(attachment.name)
    ? "eager"
    : "lazy";
                media.appendChild(image);

            } else if (item.url && item.kind === "video") {
                const video = document.createElement("video");
                video.src = item.url;
                video.muted = true;
                video.preload = "metadata";
                video.playsInline = true;
                media.appendChild(video);

            } else {
                const label = document.createElement("span");
                label.className = "zenix-attachment-file-icon";
                label.textContent = extension.toUpperCase();
                media.appendChild(label);
            }

            const details = document.createElement("div");
            details.className = "zenix-attachment-details";

            const name = document.createElement("span");
            name.className = "zenix-attachment-name";
            name.textContent = file.name;
            name.title = file.name;

            const size = document.createElement("small");
            size.textContent = formatChatFileSize(file.size);

            details.append(name, size);

            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "zenix-attachment-remove";
            remove.textContent = "×";
            remove.title = "Հեռացնել ֆայլը";
            remove.setAttribute("aria-label", "Հեռացնել " + file.name);

            remove.addEventListener("click", () => {
                const removed = zenixSelectedChatFiles.splice(index, 1)[0];

                if (removed?.url) {
                    URL.revokeObjectURL(removed.url);
                }

                renderChatAttachmentPreview();
            });

            card.append(media, details, remove);
            list.appendChild(card);
        });

        chatAttachmentPreview.appendChild(list);
    }

    if (statusMessage) {
        const status = document.createElement("div");
        status.className = "zenix-attachment-status";
        status.textContent = statusMessage;
        chatAttachmentPreview.appendChild(status);
    }
}


if (attachBtn && chatFileInput) {
    attachBtn.addEventListener("click", () => {
        chatFileInput.click();
    });

    chatFileInput.addEventListener("change", async event => {
        const files = Array.from(event.target.files || []);
        chatFileInput.value = "";

        if (files.length === 0) return;

        let plan;

        try {
            plan = await getZenixChatUploadPlan();
        } catch (error) {
            console.warn(
                "ZENIX CHAT UPLOAD PLAN ERROR:",
                error?.message || "UNKNOWN"
            );

            const errorCode =
                error?.message === "AUTH_REQUIRED"
                    ? "AUTH_REQUIRED"
                    : "PLAN_LIMITS_UNAVAILABLE";

            renderChatAttachmentPreview(
                getZenixChatUploadErrorMessage(errorCode)
            );

            return;
        }

        const limits = plan.attachments;
        let unsupportedCount = 0;
        let statusMessage = "";

        let acceptedFileBytes =
            zenixSelectedChatFiles.reduce(
                (total, item) =>
                    total + (Number(item?.file?.size) || 0),
                0
            );

        const imageExtensions = new Set([
            "jpg", "jpeg", "png", "webp", "heic", "heif"
        ]);

        const videoExtensions = new Set([
            "mp4", "webm", "mov", "mpeg", "mpg", "3gp"
        ]);

        for (const file of files) {
            if (!isSupportedChatFile(file)) {
                unsupportedCount++;
                continue;
            }

            const duplicate = zenixSelectedChatFiles.some(item =>
                item.file.name === file.name &&
                item.file.size === file.size &&
                item.file.lastModified === file.lastModified
            );

            if (duplicate) continue;

            const extension = file.name.split(".").pop().toLowerCase();
            const fileType = String(file.type || "").toLowerCase();

            let kind = "document";

            if (
                fileType.startsWith("image/") ||
                imageExtensions.has(extension)
            ) {
                kind = "image";
            } else if (
                fileType.startsWith("video/") ||
                videoExtensions.has(extension)
            ) {
                kind = "video";
            }

            if (
                zenixSelectedChatFiles.length >= limits.perMessage
            ) {
                statusMessage =
                    getZenixChatUploadErrorMessage(
                        "FILE_COUNT_LIMIT_EXCEEDED",
                        plan
                    );

                const language = String(
                    window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
                ).slice(0, 2).toLowerCase();

                const countMessages = {
                    hy: "\u{554}\u{576}\u{568} \u{57a}\u{561}\u{580}\u{567}\u{561}\u{56f}\u{578}\u{582}\u{574} \u{56f}\u{561}\u{580}\u{565}\u{56c}\u{56b} \u{567}\u{589} \u{56f}\u{581}\u{561}\u{563}\u{565}\u{56c} \u{576}\u{57e}\u{561}\u{566}\u{561}\u{563}\u{578}\u{582}\u{575}\u{561}\u{576} " + limits.perMessage + " \u{586}\u{561}\u{575}\u{56c}\u{57f}\u{589}։",
                    en: "Your plan allows up to " + limits.perMessage + " files per message.",
                    ru: "\u{41f}\u{43b}\u{430}\u{43d} \u{440}\u{430}\u{437}\u{440}\u{435}\u{448}\u{430}\u{435}\u{442} \u{43f}\u{440}\u{438}\u{43a}\u{440}\u{435}\u{43f}\u{43b}\u{44f}\u{442}\u{44c} \u{434}\u{43e} " + limits.perMessage + " \u{444}\u{430}\u{439}\u{43b}\u{43e}\u{432} \u{432} \u{43e}\u{434}\u{43d}\u{43e}\u{43c} \u{441}\u{43e}\u{43e}\u{431}\u{449}\u{435}\u{43d}\u{438}\u{438}."
                };

                statusMessage =
                    countMessages[language] || countMessages.hy;

                continue;
            }

            if (!Number.isSafeInteger(file.size) || file.size <= 0) {
                unsupportedCount++;
                continue;
            }

            const fileLimit =
                kind === "video"
                    ? limits.maxVideoBytes
                    : limits.maxFileBytes;

            if (file.size > fileLimit) {
                statusMessage =
                    getZenixChatUploadErrorMessage(
                        "FILE_TOO_LARGE",
                        plan,
                        [file]
                    );

                continue;
            }

            const projectedFileBytes =
                acceptedFileBytes + file.size;

            if (
                projectedFileBytes +
                    ZENIX_CHAT_UPLOAD_REQUEST_OVERHEAD_BYTES >
                limits.maxRequestBytes
            ) {
                statusMessage =
                    getZenixChatUploadErrorMessage(
                        "REQUEST_TOO_LARGE",
                        plan,
                        [...zenixSelectedChatFiles.map(item => item.file), file]
                    );

                continue;
            }

            let url = null;

            if (kind === "image" || kind === "video") {
                url = URL.createObjectURL(file);
            }

            zenixSelectedChatFiles.push({
                file,
                url,
                kind
            });

            acceptedFileBytes = projectedFileBytes;
        }

        if (!statusMessage && unsupportedCount > 0) {
            const language = String(
                window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
            ).slice(0, 2).toLowerCase();

            const unsupportedMessages = {
                hy: "\u{54c}\u{565}\u{580}\u{561}\u{57c}\u{578}\u{582}\u{574} \u{446}\u{56b}\u{56c}\u{565}\u{580}\u{56b} \u{442}\u{578}\u{582}\u{569}\u{56c}\u{561}\u{57f}\u{580}\u{565}\u{56c}\u{56b} \u{57b}\u{565}\u{57e}\u{561}\u{588}\u{578}\u{580}\u{57e}\u{565}\u{56c} \u{56f}\u{566}\u{56b}\u{56c}\u{565}\u{580}\u{589}: " + unsupportedCount,
                en: "Unsupported files were skipped: " + unsupportedCount,
                ru: "\u{41d}\u{435}\u{43f}\u{43e}\u{434}\u{434}\u{435}\u{440}\u{436}\u{438}\u{432}\u{430}\u{435}\u{43c}\u{44b}\u{435} \u{444}\u{430}\u{439}\u{43b}\u{44b} \u{43f}\u{440}\u{43e}\u{43f}\u{443}\u{449}\u{435}\u{43d}\u{44b}: " + unsupportedCount
            };

            statusMessage =
                unsupportedMessages[language] ||
                unsupportedMessages.hy;
        }

        renderChatAttachmentPreview(statusMessage);
    });

} else {
    console.error("ZENIX: CHAT ATTACHMENT ELEMENTS NOT FOUND");
}



let talking = false;
let busy = false;
let history = [];
let pendingChatRequests = new Map();
let pendingChatRequest = null;

let mediaRecorder = null;
let recordedChunks = [];
let listening = false;
let starting = false;
let micStartCancelled = false;
let cancelActiveRecording = null;
let activeVoiceAudio = null;
let activeBrowserUtterance = null;
let activeBrowserSpeechFinish = null;
let browserSpeechGeneration = 0;
let activeVoiceReplyGeneration = 0;

// Base64-ը մեծացնում է տվյալների ծավալը, ուստի սահմանափակում ենք
// ձայնագրության չափը՝ սերվերին չափազանց մեծ JSON հարցում չուղարկելու համար։
const MAX_VOICE_AUDIO_BYTES = 9 * 1024 * 1024;

// ==========================================
// SESSION ID
// ==========================================

const SESSION_ID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeSessionId() {
    const cryptoAPI = window.crypto;

    if (
        !cryptoAPI ||
        typeof cryptoAPI.getRandomValues !== "function"
    ) {
        throw new Error("SECURE_UUID_UNAVAILABLE");
    }

    if (typeof cryptoAPI.randomUUID === "function") {
        return cryptoAPI.randomUUID();
    }

    // Անվտանգ UUID v4 պահուստային գեներացում։
    const bytes = new Uint8Array(16);

    cryptoAPI.getRandomValues(bytes);

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(
        bytes,
        byte => byte.toString(16).padStart(2, "0")
    ).join("");

    return (
        hex.slice(0, 8) + "-" +
        hex.slice(8, 12) + "-" +
        hex.slice(12, 16) + "-" +
        hex.slice(16, 20) + "-" +
        hex.slice(20)
    );
}


let fallbackSessionId = null;

    function getSessionId() {
    try {
        const saved = localStorage.getItem("zenix_session");

        if (saved && SESSION_ID_PATTERN.test(saved)) {
            return saved;
        }

        const id = makeSessionId();
        localStorage.setItem("zenix_session", id);

        return id;

    } catch {
        if (!fallbackSessionId) {
            fallbackSessionId = makeSessionId();
        }

        return fallbackSessionId;
    }
}

let sessionId = getSessionId();

// ==========================================
// AUTHENTICATION
// ==========================================

const AUTH_TOKEN_KEY = "zenix_auth_token";

let authToken = null;

try {
    authToken = localStorage.getItem(AUTH_TOKEN_KEY);
} catch (error) {
    console.error("AUTH STORAGE ERROR:", error);
}

function getAuthToken() {
    try {
        const token =
            localStorage.getItem(AUTH_TOKEN_KEY) ||
            sessionStorage.getItem(AUTH_TOKEN_KEY);

        authToken = token;

        if (!token) {
            throw new Error("AUTH_REQUIRED");
        }

        return token;

    } catch (error) {
        if (error.message === "AUTH_REQUIRED") {
            throw error;
        }

        throw new Error("AUTH_STORAGE_ERROR");
    }
}

/* =====================================================
   ZENIX IMAGE GENERATION — FRONTEND
   ===================================================== */

const IMAGE_GENERATION_STORAGE_PREFIX =
    "zenix_pending_image_generation_v2:";

const imageGenerationBtn =
    document.getElementById("imageGenerationBtn");

const imageGenerationButtonLabel =
    document.getElementById("imageGenerationButtonLabel");

const imageGenerationStatus =
    document.getElementById("imageGenerationStatus");

const imageGenerationStatusMessage =
    imageGenerationStatus?.querySelector(
        ".zenix-image-generation-status__message"
    );

const imageGenerationDismissBtn =
    document.getElementById("imageGenerationDismissBtn");

let imageGenerationBusy = false;
let imageGenerationNotice = "";

function getImageGenerationText(key, fallback) {
    const translated = window.ZENIX_T?.(
        "interface." + key,
        fallback
    );

    return typeof translated === "string" && translated
        ? translated
        : fallback;
}

function getImageGenerationOwnerId() {
    try {
        const value =
            localStorage.getItem("zenix_user_id") ||
            sessionStorage.getItem("zenix_user_id");

        if (typeof value !== "string") {
            return null;
        }

        const ownerId = value.trim();

        if (!ownerId || ownerId.length > 256) {
            return null;
        }

        return ownerId;

    } catch (error) {
        console.warn(
            "ZENIX IMAGE OWNER READ ERROR:",
            error?.message || "UNKNOWN"
        );

        return null;
    }
}

function getImageGenerationStorageKey(ownerId, chatId) {
    if (
        typeof ownerId !== "string" ||
        !ownerId.trim() ||
        ownerId.length > 256 ||
        typeof chatId !== "string" ||
        !SESSION_ID_PATTERN.test(chatId)
    ) {
        throw new Error("IMAGE_GENERATION_STORAGE_ID_INVALID");
    }

    return IMAGE_GENERATION_STORAGE_PREFIX +
        encodeURIComponent(ownerId.trim()) +
        ":" +
        chatId;
}

function readPendingImageGeneration(chatId = sessionId) {
    const ownerId = getImageGenerationOwnerId();

    if (
        !ownerId ||
        typeof chatId !== "string" ||
        !SESSION_ID_PATTERN.test(chatId)
    ) {
        return null;
    }

    try {
        const storageKey = getImageGenerationStorageKey(
            ownerId,
            chatId
        );

        const raw = sessionStorage.getItem(storageKey);

        if (!raw) return null;

        const record = JSON.parse(raw);

        if (
            !record ||
            typeof record !== "object" ||
            Array.isArray(record) ||
            record.ownerId !== ownerId ||
            record.chatId !== chatId ||
            typeof record.requestId !== "string" ||
            !SESSION_ID_PATTERN.test(record.requestId) ||
            typeof record.prompt !== "string" ||
            !record.prompt.trim() ||
            record.prompt.length > 4000 ||
            ![
                "READY",
                "SUBMITTING",
                "IN_PROGRESS",
                "UNKNOWN",
                "RECOVERY_REQUIRED"
            ].includes(record.status)
        ) {
            sessionStorage.removeItem(storageKey);
            return null;
        }

        /*
         * A page reload may have interrupted a request.
         * Retry it using the original request ID.
         */
        if (record.status === "SUBMITTING") {
            record.status = "UNKNOWN";
        }

        return record;

    } catch (error) {
        console.warn(
            "ZENIX IMAGE REQUEST RESTORE ERROR:",
            error?.message || "UNKNOWN"
        );

        return null;
    }
}

let pendingImageGeneration =
    readPendingImageGeneration(sessionId);

function persistPendingImageGeneration() {
    const record = pendingImageGeneration;

    if (!record) {
        throw new Error("IMAGE_GENERATION_REQUEST_MISSING");
    }

    const storageKey = getImageGenerationStorageKey(
        record.ownerId,
        record.chatId
    );

    sessionStorage.setItem(
        storageKey,
        JSON.stringify(record)
    );
}

function clearPendingImageGeneration(
    record = pendingImageGeneration
) {
    try {
        if (record) {
            const storageKey = getImageGenerationStorageKey(
                record.ownerId,
                record.chatId
            );

            sessionStorage.removeItem(storageKey);
        }

        if (pendingImageGeneration === record) {
            pendingImageGeneration = null;
        }

        updateImageGenerationUI();

        return true;

    } catch (error) {
        console.error(
            "ZENIX IMAGE REQUEST STORAGE CLEANUP ERROR:",
            error
        );

        return false;
    }
}
function getImageGenerationProviderResetLabel() {
    const now = new Date();
    const nextReset = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
        0, 0, 0, 0
    ));

    try {
        return new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "short"
        }).format(nextReset);
    } catch {
        return nextReset.toLocaleString();
    }
}

function getImageGenerationErrorText(errorCode, resetAt) {
    if ([
        "IMAGE_WORKERS_AI_DAILY_ALLOCATION_EXHAUSTED",
        "CLOUDFLARE_IMAGE_DAILY_LIMIT_REACHED",
        "IMAGE_GENERATION_DAILY_LIMIT_REACHED"
    ].includes(errorCode)) {
        const message = getImageGenerationText(
            "imageProviderDailyLimit",
            "The free AI image-generation allowance has been used up. Expected reset: {time} (your local time). The provider may restore access later than expected."
        );

        return message.replace(
            /\{time\}/g,
            getImageGenerationProviderResetLabel()
        );
    }
    if (errorCode === "USAGE_LIMIT_EXCEEDED") {
        const timestamp = typeof resetAt === "string" ? Date.parse(resetAt) : NaN;

        if (Number.isFinite(timestamp)) {
            const resetDate = new Date(timestamp);
            let resetLabel;

            try {
                resetLabel = new Intl.DateTimeFormat(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short"
                }).format(resetDate);
            } catch {
                resetLabel = resetDate.toLocaleString();
            }

            return getImageGenerationText(
                "imageLimitWithReset",
                "The image generation quota has been reached. You can create another image after {time} (your local time)."
            ).replace(/\{time\}/g, resetLabel);
        }

        return getImageGenerationText(
            "imageLimit",
            "Image generation quota exceeded."
        );
    }

    if (
        [
            "GEMINI_API_KEY_MISSING",
            "IMAGE_GENERATION_SERVICE_UNAVAILABLE",
            "IMAGE_GENERATION_STORAGE_NOT_CONFIGURED"
        ].includes(errorCode)
    ) {
        return getImageGenerationText(
            "imageUnavailable",
            "Image generation is currently unavailable."
        );
    }

    return getImageGenerationText(
        "imageFailed",
        "Image generation failed. Try again."
    );
}

function updateImageGenerationUI() {
    if (!imageGenerationBtn) return;

    const record = pendingImageGeneration;
    const sameChat = Boolean(
        record && record.chatId === sessionId
    );

    let buttonText = getImageGenerationText(
        "imageGenerate",
        "Create image"
    );

    let statusText = imageGenerationNotice;

    if (record) {
        if (!sameChat) {
            statusText = getImageGenerationText(
                "imageReturnToChat",
                "Return to the chat where image generation was started."
            );

        } else {
            buttonText = getImageGenerationText(
                "imageCheck",
                "Check status"
            );

            switch (record.status) {
                case "SUBMITTING":
                    statusText = getImageGenerationText(
                        "imageGenerating",
                        "Creating image..."
                    );
                    break;

                case "IN_PROGRESS":
                    statusText = getImageGenerationText(
                        "imageInProgress",
                        "Image generation is in progress."
                    );
                    break;

                case "RECOVERY_REQUIRED":
                    buttonText = getImageGenerationText(
                        "imageCheck",
                        "Resume the same request"
                    );
                    statusText = getImageGenerationText(
                        "imageRecoveryRequired",
                        "The result is uncertain. This action resumes the same request when possible. Do not create a new request."
                    );
                    break;

                case "UNKNOWN":
                default:
                    statusText = getImageGenerationText(
                        "imageNetwork",
                        "Connection issue. Retrying will use the same request ID."
                    );
                    break;
            }
        }
    }


    const disabled =
        busy ||
        imageGenerationBusy ||
        Boolean(pendingChatRequest) ||
        Boolean(record && !sameChat) ||
        (!record && !String(input?.value || "").trim());

    imageGenerationBtn.disabled = disabled;
    imageGenerationBtn.title = buttonText;
    imageGenerationBtn.setAttribute("aria-label", buttonText);

    if (imageGenerationButtonLabel) {
        imageGenerationButtonLabel.textContent = buttonText;
    }

    const imageGenerationIsActive = Boolean(
        record &&
        sameChat &&
        ["SUBMITTING", "IN_PROGRESS"].includes(record.status)
    );

    if (imageGenerationStatusMessage) {
        imageGenerationStatusMessage.textContent = statusText;
    }

    if (imageGenerationStatus) {
        imageGenerationStatus.hidden = !statusText;

        imageGenerationStatus.classList.toggle(
            "is-generating",
            imageGenerationIsActive
        );

        imageGenerationStatus.setAttribute(
            "aria-busy",
            String(imageGenerationIsActive)
        );
    }

    if (imageGenerationDismissBtn) {
        imageGenerationDismissBtn.textContent =
            getImageGenerationText(
                "imageDismiss",
                "Clear pending request"
            );

        imageGenerationDismissBtn.hidden = !(
            record &&
            sameChat &&
            !imageGenerationBusy &&
            record.status === "READY"
        );
    }
}

function dismissPendingImageGeneration() {
    const record = pendingImageGeneration;

    if (
        !record ||
        record.chatId !== sessionId ||
        imageGenerationBusy ||
        !imageGenerationDismissBtn
    ) {
        return;
    }

    const warning = getImageGenerationText(
        "imageDismissed",
        "The previous generation may already have been charged."
    );

    if (!window.confirm(warning)) return;

    if (clearPendingImageGeneration(record)) {
        imageGenerationNotice = warning;
        updateImageGenerationUI();
    }
}

function setImageGenerationState(record, state) {
    if (
        !record ||
        pendingImageGeneration !== record
    ) {
        return;
    }

    record.status = state;
    persistPendingImageGeneration();
    updateImageGenerationUI();
}

function validateGeneratedImageAttachment(attachment) {
    return Boolean(
        attachment &&
        typeof attachment === "object" &&
        !Array.isArray(attachment) &&
        typeof attachment.id === "string" &&
        SESSION_ID_PATTERN.test(attachment.id) &&
        typeof attachment.name === "string" &&
        attachment.name.length > 0 &&
        attachment.name.length <= 255 &&
        [
            "image/png",
            "image/jpeg",
            "image/webp"
        ].includes(attachment.mimeType) &&
        Number.isSafeInteger(attachment.size) &&
        attachment.size > 0 &&
        attachment.kind === "image"
    );
}

async function runImageGeneration() {
    if (
        !imageGenerationBtn ||
        busy ||
        imageGenerationBusy ||
        pendingChatRequest
    ) {
        return;
    }

    let record = pendingImageGeneration;

    if (record && record.chatId !== sessionId) {
        updateImageGenerationUI();
        return;
    }


    let token;

    try {
        token = getAuthToken();
    } catch (error) {
        logoutUser();
        return;
    }

    const ownerId = getImageGenerationOwnerId();

    if (!ownerId) {
        imageGenerationNotice = getImageGenerationText(
            "imageUnavailable",
            "Please sign in again before creating an image."
        );

        updateImageGenerationUI();
        return;
    }

    if (record && record.ownerId !== ownerId) {
        imageGenerationNotice = getImageGenerationText(
            "imageRecoveryRequired",
            "The saved image request belongs to another account."
        );

        updateImageGenerationUI();
        return;
    }
    if (!record) {
        const prompt = String(input?.value || "").trim();

        if (!prompt) {
            imageGenerationNotice = getImageGenerationText(
                "imagePromptRequired",
                "Describe the image first."
            );
            updateImageGenerationUI();
            return;
        }

        if (prompt.length > 4000) {
            imageGenerationNotice = getImageGenerationText(
                "imagePromptTooLong",
                "The image description is too long."
            );
            updateImageGenerationUI();
            return;
        }

        if (
            typeof sessionId !== "string" ||
            !SESSION_ID_PATTERN.test(sessionId)
        ) {
            imageGenerationNotice = getImageGenerationText(
                "imageFailed",
                "Invalid chat session."
            );
            updateImageGenerationUI();
            return;
        }

        try {
            record = {
                chatId: sessionId,
                requestId: makeSessionId(),
                prompt,
                ownerId,
                status: "READY",
                createdAt: new Date().toISOString()
            };

            pendingImageGeneration = record;

            /*
             * Persistence must succeed before the HTTP request is sent.
             * Otherwise a page refresh could lose the idempotency key.
             */
            persistPendingImageGeneration();

        } catch (error) {
            pendingImageGeneration = null;

            imageGenerationNotice = getImageGenerationText(
                "imageUnavailable",
                "Image generation is currently unavailable."
            );

            console.error(
                "ZENIX IMAGE REQUEST INITIALIZATION ERROR:",
                error
            );

            updateImageGenerationUI();
            return;
        }
    }

    imageGenerationNotice = "";
    imageGenerationBusy = true;
    busy = true;

    if (sendBtn) {
        sendBtn.disabled = true;
    }

    try {
        setImageGenerationState(
            record,
            record.status === "RECOVERY_REQUIRED"
                ? "RECOVERY_REQUIRED"
                : "SUBMITTING"
        );

        // Replay the same idempotent request. The server journal decides whether
        // to return the result, report an active owner, or resume the accepted Horde job.
        // Never create a new request ID or quota reservation during recovery.
        const requestUrl = API_URL + "/api/image-generation";
        const requestOptions = {
            method: "POST",
            headers: {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                chatId: record.chatId,
                requestId: record.requestId,
                prompt: record.prompt
            })
        };

        const response = await fetch(requestUrl, requestOptions);

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const responseText = await response.text();

        let data = null;

        try {
            data = responseText
                ? JSON.parse(responseText)
                : null;
        } catch {
            throw new Error("IMAGE_GENERATION_INVALID_JSON");
        }

        /*
         * Recovery replays this same idempotent POST request.
         * The dedicated GET status endpoint is read-only and does not resume generation.
         */
        if (
            response.status === 202 ||
            data?.status === "IN_PROGRESS"
        ) {
            setImageGenerationState(record, "IN_PROGRESS");
            return;
        }

        const errorCode =
            typeof data?.error === "string"
                ? data.error
                : "IMAGE_GENERATION_FAILED";

        if (
            data?.recoveryRequired === true ||
            errorCode === "IMAGE_GENERATION_RECOVERY_REQUIRED" ||
            errorCode === "IMAGE_REQUEST_IDEMPOTENCY_CONFLICT"
        ) {
            setImageGenerationState(
                record,
                "RECOVERY_REQUIRED"
            );
            return;
        }

        if (!response.ok || data?.success !== true) {
            if (
                typeof data?.error !== "string"
            ) {
                throw new Error("IMAGE_GENERATION_RESPONSE_INVALID");
            }

            const knownSafeFailures = new Set([
                "USAGE_LIMIT_EXCEEDED",
                "GEMINI_API_KEY_MISSING",
                "IMAGE_GENERATION_SERVICE_UNAVAILABLE",
                "IMAGE_GENERATION_STORAGE_NOT_CONFIGURED"
            ]);

            const terminalFailure =
                (
                    response.status >= 400 &&
                    response.status < 500 &&
                    response.status !== 408
                ) ||
                data?.recoveryRequired === false ||
                knownSafeFailures.has(errorCode);

            if (!terminalFailure) {
                throw new Error(errorCode);
            }

            imageGenerationNotice =
                getImageGenerationErrorText(errorCode, data?.resetAt);

            if (!clearPendingImageGeneration(record)) {
                imageGenerationNotice = getImageGenerationText(
                    "imageUnavailable",
                    "Image generation is currently unavailable."
                );
            }

            return;
        }

        if (
            data.requestId !== record.requestId ||
            !Array.isArray(data.attachments) ||
            data.attachments.length !== 1 ||
            !validateGeneratedImageAttachment(data.attachments[0])
        ) {
            throw new Error("IMAGE_GENERATION_RESULT_INVALID");
        }

        if (sessionId !== record.chatId) {
            setImageGenerationState(record, "UNKNOWN");
            imageGenerationNotice = getImageGenerationText(
                "imageReturnToChat",
                "Return to the original chat."
            );
            return;
        }

        const attachment = data.attachments[0];

        const alreadyInHistory = history.some(item =>
            item?.role === "assistant" &&
            Array.isArray(item.attachments) &&
            item.attachments.some(entry =>
                entry?.id === attachment.id
            )
        );

        if (!alreadyInHistory) {
            if (!messages) {
                throw new Error("IMAGE_GENERATION_CHAT_VIEW_UNAVAILABLE");
            }

            const userSelector =
                '[data-image-generation-request-id="' +
                record.requestId +
                '"][data-image-generation-role="user"]';

            const assistantSelector =
                '[data-image-generation-request-id="' +
                record.requestId +
                '"][data-image-generation-role="assistant"]';

            let userElement = messages.querySelector(userSelector);

            if (!userElement) {
                userElement = addMessage(
                    record.prompt,
                    "user",
                    [],
                    record.chatId
                );

                if (!userElement) {
                    throw new Error("IMAGE_GENERATION_USER_MESSAGE_FAILED");
                }

                userElement.dataset.imageGenerationRequestId =
                    record.requestId;

                userElement.dataset.imageGenerationRole = "user";
            }

            let assistantElement =
                messages.querySelector(assistantSelector);

            if (!assistantElement) {
                assistantElement = addMessage(
                    "",
                    "bot",
                    [attachment],
                    record.chatId
                );

                if (!assistantElement) {
                    throw new Error("IMAGE_GENERATION_IMAGE_MESSAGE_FAILED");
                }

                assistantElement.dataset.imageGenerationRequestId =
                    record.requestId;

                assistantElement.dataset.imageGenerationRole =
                    "assistant";
            }

            history.push(
                {
                    role: "user",
                    text: record.prompt
                },
                {
                    role: "assistant",
                    text: "",
                    attachments: [attachment]
                }
            );

            if (history.length > 20) {
                history = history.slice(-20);
            }
        }

        if (
            input &&
            input.value.trim() === record.prompt
        ) {
            input.value = "";
            resizeChatInput();
        }

        imageGenerationNotice = getImageGenerationText(
            "imageSuccess",
            "Image created successfully."
        );

        if (!clearPendingImageGeneration(record)) {
            /*
             * Keep the same ID in memory if storage cleanup fails.
             * A replay will return the saved image without charging again.
             */
            record.status = "UNKNOWN";
            try {
                persistPendingImageGeneration();
            } catch (storageError) {
                console.error(
                    "ZENIX IMAGE REQUEST SAVE ERROR:",
                    storageError
                );
            }
        }

    } catch (error) {
        console.error(
            "ZENIX IMAGE GENERATION FRONTEND ERROR:",
            error
        );

        if (pendingImageGeneration === record) {
            record.status = "UNKNOWN";

            try {
                persistPendingImageGeneration();
            } catch (storageError) {
                console.error(
                    "ZENIX IMAGE REQUEST RECOVERY SAVE ERROR:",
                    storageError
                );
            }

            imageGenerationNotice = getImageGenerationText(
                "imageNetwork",
                "Connection issue. Retrying will use the same request ID."
            );
        }

    } finally {
        imageGenerationBusy = false;
        busy = false;

        if (sendBtn) {
            sendBtn.disabled = Boolean(pendingChatRequest);
        }

        updateImageGenerationUI();
    }
}

if (imageGenerationBtn) {
    imageGenerationBtn.addEventListener(
        "click",
        runImageGeneration
    );
}

if (imageGenerationDismissBtn) {
    imageGenerationDismissBtn.addEventListener(
        "click",
        dismissPendingImageGeneration
    );
}

if (input) {
    input.addEventListener("input", () => {
        imageGenerationNotice = "";
        updateImageGenerationUI();
    });
}

window.addEventListener(
    "zenix:languageChanged",
    updateImageGenerationUI
);

updateImageGenerationUI();

/* =====================================================
   END ZENIX IMAGE GENERATION — FRONTEND
   ===================================================== */


function saveAuthToken(token, remember = true) {
    if (typeof token !== "string" || !token.trim()) {
        throw new Error("INVALID_AUTH_TOKEN");
    }

    try {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        sessionStorage.removeItem(AUTH_TOKEN_KEY);

        if (remember) {
            localStorage.setItem(AUTH_TOKEN_KEY, token);
        } else {
            sessionStorage.setItem(AUTH_TOKEN_KEY, token);
        }

        authToken = token;

    } catch (error) {
        console.error("AUTH TOKEN SAVE ERROR:", error);
        throw new Error("AUTH_STORAGE_ERROR");
    }
}

function saveAuthUser(data, remember = true) {
    if (
        !data ||
        typeof data.name !== "string" ||
        !data.name.trim() ||
        typeof data.userId !== "string" ||
        !data.userId.trim()
    ) {
        throw new Error("INVALID_AUTH_USER");
    }

    try {
        localStorage.removeItem("zenix_user_name");
        sessionStorage.removeItem("zenix_user_name");

        localStorage.removeItem("zenix_user_id");
        sessionStorage.removeItem("zenix_user_id");

        const storage = remember ? localStorage : sessionStorage;

        storage.setItem("zenix_user_name", data.name.trim());
        storage.setItem("zenix_user_id", data.userId.trim());

    } catch (error) {
        console.error("AUTH USER SAVE ERROR:", error);
        throw new Error("AUTH_STORAGE_ERROR");
    }
}
function logoutUser() {
    try {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        sessionStorage.removeItem(AUTH_TOKEN_KEY);
        localStorage.removeItem("zenix_user_name");
        sessionStorage.removeItem("zenix_user_name");

        // Մաքրում ենք նախորդ օգտատիրոջ Session ID-ն։
        localStorage.removeItem("zenix_user_id");
        sessionStorage.removeItem("zenix_user_id");
        localStorage.removeItem("zenix_session");

    } catch (error) {
        console.error("AUTH LOGOUT ERROR:", error);
    }

    pendingChatRequests.forEach(request => {
        const items = Array.isArray(request?.attachmentItems)
            ? request.attachmentItems
            : [];

        items.forEach(item => {
            if (item?.url) {
                try {
                    URL.revokeObjectURL(item.url);
                } catch (error) {
                    console.warn("ZENIX LOGOUT URL CLEANUP:", error);
                }

                item.url = null;
            }
        });
    });

    pendingChatRequests.clear();
    pendingChatRequest = null;

    // Keep the per-user image request for same-tab re-authentication.
    pendingImageGeneration = null;
    imageGenerationBusy = false;

    authToken = null;
    window.location.href = "register.html";
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, function (char) {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return entities[char];
    });
}

function updateAuthArea() {
    const authArea = document.getElementById("authArea");

    if (!authArea) return;

    let userName = "";

    try {
        userName =
            localStorage.getItem("zenix_user_name") ||
            sessionStorage.getItem("zenix_user_name") ||
            "";
    } catch (error) {
        console.error("AUTH USER READ ERROR:", error);
    }

    if (userName) {
        authArea.innerHTML = `
            <div class="auth-user">
                <span class="user-profile">
                    <i data-lucide="user-round"></i>
                    ${escapeHTML(userName)}
                </span>

                <button
                    class="logout-button"
                    onclick="logoutUser()"
                    title="Ելք"
                    aria-label="Ելք"
                    type="button"
                >
                    ↪
                </button>
            </div>
        `;
    } else {
        authArea.innerHTML = `
            <a href="register.html" class="auth-link">
                Մուտք / Գրանցում
            </a>
        `;
    }
}

updateAuthArea();


// ==========================================
// LOGIN AND REGISTER
// ==========================================

const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");

const loginButton = document.getElementById("login-button");
const registerButton = document.getElementById("register-button");

const authMessage = document.getElementById("auth-message");
const resendVerificationButton = document.getElementById("resend-verification-button");
let pendingVerificationEmail = null;

let activeAuthMessage = null;
let activeAuthMessageError = false;

const AUTH_MESSAGES = Object.freeze({

    ALL_FIELDS_REQUIRED: {
        hy: "Լրացրու բոլոր դաշտերը։",
        en: "Please complete all fields.",
        ru: "Заполните все поля."
    },

    INVALID_NAME: {
        hy: "Անունը պետք է լինի 2-50 նիշ։",
        en: "Name must be 2-50 characters long.",
        ru: "Имя должно содержать от 2 до 50 символов."
    },

    INVALID_EMAIL: {
        hy: "Էլեկտրոնային փոստի հասցեն սխալ է։",
        en: "Please enter a valid email address.",
        ru: "Укажите корректный адрес электронной почты."
    },

    INVALID_PASSWORD: {
        hy: "Գաղտնաբառը պետք է լինի առնվազն 8 նիշ։",
        en: "Password must be at least 8 characters long.",
        ru: "Пароль должен содержать не менее 8 символов."
    },

    EMAIL_ALREADY_REGISTERED: {
        hy: "Այս էլեկտրոնային փոստի հասցեն արդեն գրանցված է։",
        en: "An account with this email address already exists.",
        ru: "Этот адрес электронной почты уже зарегистрирован."
    },

    EMAIL_AND_PASSWORD_REQUIRED: {
        hy: "Լրացրու էլեկտրոնային փոստի հասցեն և գաղտնաբառը։",
        en: "Pl ease enter your email address and password.",
        ru: "Введите адрес электронной почты и пароль."
    },

    INVALID_CREDENTIALS: {
        hy: "Էլեկտրոնային փոստի հասցեն կամ գաղտնաբառը սխալ է։",
        en: "The email address or password is incorrect.",
        ru: "Неверный адрес электронной почты или пароль."
    },

    INVALID_OR_EXPIRED_VERIFICATION_TOKEN: {
        hy: "Հաստատման հղումն անվավեր է, ժամկետանց է կամ արդեն օգտագործվել է։",
        en: "This verification link is invalid, expired, or has already been used.",
        ru: "Ссылка подтверждения недействительна, срок её действия истёк или она уже использована."
    },

    EMAIL_VERIFICATION_FAILED: {
        hy: "Էլեկտրոնային փոստի հաստատումը չհաջողվեց։ Փորձիր կրկին։",
        en: "Email verification could not be completed. Please try again.",
        ru: "Не удалось подтвердить адрес электронной почты. Попробуйте ещё раз."
    },

    EMAIL_NOT_VERIFIED: {
        hy: "Մուտք գործելուց առաջ հաստատիր էլեկտրոնային փոստի հասցեն։",
        en: "Please verify your email address before logging in.",
        ru: "Перед входом подтвердите адрес электронной почты."
    },

    EMAIL_VERIFICATION_REQUIRED: {
        hy: "Մուտք գործելու համար անհրաժեշտ է հաստատել էլեկտրոնային փոստի հասցեն։",
        en: "Email verification is required before logging in.",
        ru: "Для входа необходимо подтвердить адрес электронной почты."
    },

    RESEND_VERIFICATION_BUTTON: {
        hy: "Կրկին ուղարկել հաստատման նամակը",
        en: "Resend verification email",
        ru: "Отправить письмо подтверждения повторно."
    },

    VERIFICATION_RESEND_ACCEPTED: {
        hy: "Հարցումն ընդունվել է։ Ստուգիր Inbox և Spam բաժինները։ Եթե նամակը չստացվի, սպասիր 60 վայրկյան և փորձիր կրկին։",
        en: "The request was accepted. Check your Inbox and Spam folders. If no email arrives, wait 60 seconds before trying again.",
        ru: "Запрос принят. Проверьте папки «Входящие» и «Спам». Если письмо не пришло, подождите 60 секунд и попробуйте снова."
    },
    VERIFICATION_EMAIL_SEND_FAILED: {
        hy: "Հաշիվը ստեղծվել է, բայց հաստատման նամակը չի ուղարկվել։ Կապվիր ZENIX աջակցության հետ։",
        en: "Your account was created, but the verification email could not be sent. Please contact ZENIX support.",
        ru: "Аккаунт создан, но письмо подтверждения не удалось отправить. Обратитесь в службу поддержки ZENIX."
    },

    REGISTRATION_FAILED: {
        hy: "Գրանցումը չհաջողվեց։",
        en: "Registration failed.",
        ru: "Не удалось зарегистрироваться."
    },

    LOGIN_FAILED: {
        hy: "Մուտքը չհաջողվեց։",
        en: "Login failed.",
        ru: "Не удалось войти."
    },

    SERVER_INVALID_RESPONSE: {
        hy: "Սերվերը սխալ պատասխան է վերադարձրել։",
        en: "The server returned an invalid response.",
        ru: "Сервер вернул некорректный ответ."
    },

    ACTION_FAILED: {
        hy: "Գործողությունը չհաջողվեց։ Փորձիր կրկին։",
        en: "The operation failed. Please try again.",
        ru: "Не удалось выполнить операцию. Попробуйте ещё раз."
    },

    INVALID_VERIFICATION_LINK: {
        hy: "Էլեկտրոնային փոստի հաստատման հղումն անվավեր է։",
        en: "This email verification link is invalid.",
        ru: "Эта ссылка для подтверждения электронной почты недействительна."
    },

    VERIFYING_EMAIL: {
        hy: "Ստուգվում է ZENIX էլեկտրոնային փոստի հասցեն։ Խնդրում ենք սպասել։",
        en: "Verifying your ZENIX email address. Please wait...",
        ru: "Проверяем адрес электронной почты ZENIX. Пожалуйста, подождите..."
    },

    EMAIL_VERIFIED: {
        hy: "Էլեկտրոնային փոստի հասցեն հաջողությամբ հաստատվել է։ Այժմ կարող ես մուտք գործել ZENIX։",
        en: "Your email address has been verified successfully. You can now log in to ZENIX.",
        ru: "Адрес электронной почты успешно подтверждён. Теперь вы можете войти в ZENIX."
    },

    REGISTRATION_CHECK_EMAIL: {
        hy: "ZENIX հաշիվը ստեղծվել է։ Ստուգիր էլեկտրոնային փոստդ և հաստատիր հասցեդ՝ մուտք գործելուց առաջ։",
        en: "Your ZENIX account was created. Check your email and verify your address before logging in.",
        ru: "Ваш аккаунт ZENIX создан. Проверьте почту и подтвердите адрес перед входом."
    },

    VERIFICATION_EMAIL_NOT_SENT: {
        hy: "Հաշիվը ստեղծվել է, բայց հաստատման նամակը չի ուղարկվել։ Կապվիր ZENIX աջակցության հետ։",
        en: "Your account was created, but the verification email was not sent. Please contact ZENIX support.",
        ru: "Аккаунт создан, но письмо подтверждения не отправлено. Обратитесь в службу поддержки ZENIX."
    },

    PASSWORDS_DO_NOT_MATCH: {
        hy: "Գաղտնաբառերը չեն համընկնում։",
        en: "The passwords do not match.",
        ru: "Пароли не совпадают."
    },

    REGISTRATION_SUCCESS: {
        hy: "Գրանցումը հաջողվեց։ Բարի գալուստ ZENIX NOVA։",
        en: "Registration successful. Welcome to ZENIX NOVA.",
        ru: "Регистрация прошла успешно. Добро пожаловать в ZENIX NOVA."
    },

    LOGIN_SUCCESS: {
        hy: "Մուտքը հաջողվեց։ Բարի վերադարձ։",
        en: "Login successful. Welcome back.",
        ru: "Вход выполнен успешно. С возвращением!"
    },

    PASSWORD_RESET_REQUEST_ACCEPTED: {
        hy: "Եթե այս հասցեով հաշիվ գոյություն ունի, վերականգնման կոդը կուղարկվի այդ հասցեին։",
        en: "If an account exists for this email address, a reset code will be sent shortly.",
        ru: "Если учётная запись с таким адресом существует, код для сброса пароля будет отправлен в ближайшее время."
    },

    PASSWORD_RESET_COMPLETED: {
        hy: "Գաղտնաբառը հաջողությամբ փոխվել է։ Այժմ կարող ես մուտք գործել։",
        en: "Your password has been reset successfully. You can now log in.",
        ru: "Пароль успешно изменён. Теперь вы можете войти."
    },

    INVALID_OR_EXPIRED_RESET_CODE: {
        hy: "Վերականգնման կոդն անվավեր է, ժամկետանց է կամ այլևս չի գործում։",
        en: "The reset code is invalid, expired, or no longer usable.",
        ru: "Код сброса недействителен, срок его действия истёк или он больше не действует."
    },

    TOO_MANY_REQUESTS: {
        hy: "Չափազանց շատ հարցումներ են կատարվել։ Փորձիր ավելի ուշ։",
        en: "Too many requests. Please try again later.",
        ru: "Слишком много запросов. Попробуйте позже."
    },
    PASSWORD_RESET_UNAVAILABLE: {
        hy: "Գաղտնաբառի վերականգնումը դեռ միացված չէ։",
        en: "Password recovery is not available yet.",
        ru: "Восстановление пароля пока недоступно."
    },

    PLEASE_WAIT: {
        hy: "Խնդրում եմ սպասիր...",
        en: "Please wait...",
        ru: "Пожалуйста, подождите."
    }

});

const AUTH_PAGE_TRANSLATIONS = Object.freeze({

    "page.title": {
        hy: "ZENIX NOVA | Մուտք և գրանցում",
        en: "ZENIX NOVA | Login & Register",
        ru: "ZENIX NOVA | Вход и регистрация"
    },

    "brand.tagline": {
        hy: "ՔՈ ԱՆՁՆԱԿԱՆ AI ՕԳՆԱԿԱՆԸ",
        en: "YOUR PERSONAL AI ASSISTANT",
        ru: "ТВОЙ ПЕРСОНАЛЬНЫЙ ИИ-АССИСТЕНТ"
    },

    "welcome.status": {
        hy: "ԲԱՐԻ ԳԱԼՈՒՍՏ ZENIX NOVA",
        en: "WELCOME TO ZENIX NOVA",
        ru: "ДОБРО ПОЖАЛОВАТЬ В ZENIX NOVA"
    },

    "welcome.title": {
        hy: "Բարի գալուստ",
        en: "Welcome",
        ru: "Добро пожаловать"
    },

    "welcome.description": {
        hy: "Քո անձնական AI օգնականը սպասում է քեզ։",
        en: "Your personal AI assistant is waiting for you.",
        ru: "Твой персональный ИИ-помощник ждёт тебя."
    },

    "login.tab": {
        hy: "Մուտք",
        en: "Login",
        ru: "Вход"
    },

    "register.tab": {
        hy: "Գրանցում",
        en: "Register",
        ru: "Регистрация"
    },

    "login.email.label": {
        hy: "Էլեկտրոնային փոստ",
        en: "Email address",
        ru: "Электронная почта"
    },

    "login.password.label": {
        hy: "Գաղտնաբառ",
        en: "Password",
        ru: "Пароль"
    },

    "login.password.placeholder": {
        hy: "Մուտքագրիր գաղտնաբառը",
        en: "Enter your password",
        ru: "Введите пароль"
    },

    "login.remember": {
        hy: "Հիշել ինձ",
        en: "Remember me",
        ru: "Запомнить меня"
    },

    "login.forgot": {
        hy: "Մոռացե՞լ ես գաղտնաբառը",
        en: "Forgot password?",
        ru: "Забыли пароль?"
    },

    "login.submit": {
        hy: "ՄՈՒՏՔ ԳՈՐԾԵԼ",
        en: "LOG IN",
        ru: "ВОЙТИ"
    },

    "register.name.label": {
        hy: "Անուն",
        en: "Name",
        ru: "Имя"
    },

    "register.name.placeholder": {
        hy: "Մուտքագրիր անունդ",
        en: "Enter your name",
        ru: "Введите имя"
    },

    "register.email.label": {
        hy: "Էլեկտրոնային փոստ",
        en: "Email address",
        ru: "Электронная почта"
    },

    "register.password.label": {
        hy: "Գաղտնաբառ",
        en: "Password",
        ru: "Пароль"
    },

    "register.password.placeholder": {
        hy: "Ստեղծիր գաղտնաբառ",
        en: "Create a password",
        ru: "Создайте пароль"
    },

    "register.confirm.label": {
        hy: "Կրկնիր գաղտնաբառը",
        en: "Confirm password",
        ru: "Повторите пароль"
    },

    "register.confirm.placeholder": {
        hy: "Կրկին մուտքագրիր գաղտնաբառը",
        en: "Re-enter your password",
        ru: "Повторите пароль"
    },

    "register.submit": {
        hy: "ԳՐԱՆՑՎԵԼ",
        en: "SIGN UP",
        ru: "ЗАРЕГИСТРИРОВАТЬСЯ"
    },

    "security.message": {
        hy: "Քո տեղեկատվությունը պաշտպանված է։",
        en: "Your information is protected.",
        ru: "Ваша информация защищена."
    },

    "password.reset.title": {
        hy: "Գաղտնաբառի վերականգնում",
        en: "Password Recovery",
        ru: "Восстановление пароля"
    },

    "password.reset.description": {
        hy: "Մուտքագրիր էլեկտրոնային փոստիդ հասցեն՝ վերականգնման կոդ ստանալու համար։",
        en: "Enter your email address to receive a password reset code.",
        ru: "Введите адрес электронной почты, чтобы получить код сброса пароля."
    },

    "password.reset.codeDescription": {
        hy: "Մուտքագրիր էլեկտրոնային փոստին ուղարկված 8-նիշ կոդը և նոր գաղտնաբառը։",
        en: "Enter the 8-digit code sent to your email address and choose a new password.",
        ru: "Введите 8-значный код, отправленный на вашу почту, и задайте новый пароль."
    },

    "password.reset.email": {
        hy: "Էլեկտրոնային փոստի հասցե",
        en: "Email address",
        ru: "Адрес электронной почты"
    },

    "password.reset.send": {
        hy: "ՈՒՂԱՐԿԵԼ ԿՈԴԸ",
        en: "SEND CODE",
        ru: "ОТПРАВИТЬ КОД"
    },

    "password.reset.code": {
        hy: "8-նիշ վերականգնման կոդ",
        en: "8-digit reset code",
        ru: "8-значный код восстановления"
    },

    "password.reset.newPassword": {
        hy: "Նոր գաղտնաբառ",
        en: "New password",
        ru: "Новый пароль"
    },

    "password.reset.confirmPassword": {
        hy: "Հաստատիր նոր գաղտնաբառը",
        en: "Confirm new password",
        ru: "Подтвердите новый пароль"
    },

    "password.reset.submit": {
        hy: "ՓՈԽԵԼ ԳԱՂՏՆԱԲԱՌԸ",
        en: "RESET PASSWORD",
        ru: "ИЗМЕНИТЬ ПАРОЛЬ"
    },

    "password.reset.back": {
        hy: "Վերադառնալ մուտք",
        en: "Back to Login",
        ru: "Вернуться ко входу"
    },

    "password.reset.changeEmail": {
        hy: "Փոխել էլեկտրոնային փոստը",
        en: "Change email address",
        ru: "Изменить адрес электронной почты"
    },
    "footer.rights": {
        hy: "© 2027 ZENIX NOVA. ԲՈԼՈՐ ԻՐԱՎՈՒՆՔՆԵՐԸ ՊԱՇՏՊԱՆՎԱԾ ԵՆ։",
        en: "© 2027 ZENIX NOVA. ALL RIGHTS RESERVED.",
        ru: "© 2027 ZENIX NOVA. ВСЕ ПРАВА ЗАЩИЩЕНЫ."
    }

});

function getAuthPageTranslation(key) {
    const languageCode =
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy";

    const translations = AUTH_PAGE_TRANSLATIONS[key];

    return translations
        ? (translations[languageCode] || translations.hy)
        : "";
}

function applyAuthPageTranslations() {
    document.querySelectorAll("[data-auth-i18n]").forEach(element => {
        const key = element.getAttribute("data-auth-i18n");

        if (
            element.classList.contains("button-text") &&
            element.closest("button")?.getAttribute("aria-busy") === "true"
        ) {
            element.textContent = getAuthMessageText("PLEASE_WAIT");
            return;
        }

        const translated = getAuthPageTranslation(key);

        if (translated) {
            element.textContent = translated;
        }
    });

    document.querySelectorAll("[data-auth-i18n-placeholder]").forEach(element => {
        const key = element.getAttribute("data-auth-i18n-placeholder");
        const translated = getAuthPageTranslation(key);

        if (translated) {
            element.placeholder = translated;
        }
    });

    document.querySelectorAll("[data-auth-i18n-title]").forEach(element => {
        const key = element.getAttribute("data-auth-i18n-title");
        const translated = getAuthPageTranslation(key);

        if (translated) {
            element.textContent = translated;
        }
    });
}

window.addEventListener(
    "zenix:languageChanged",
    applyAuthPageTranslations
);

applyAuthPageTranslations();
const AUTH_MESSAGE_ALIASES = Object.freeze({

    "Լրացրու բոլոր դաշտերը։": "ALL_FIELDS_REQUIRED",
    "Անունը պետք է լինի 2-50 նիշ։": "INVALID_NAME",
    "Էլեկտրոնային փոստը ճիշտ չէ։": "INVALID_EMAIL",
    "Գաղտնաբառը պետք է լինի առնվազն 8 նիշ։": "INVALID_PASSWORD",
    "Այս էլեկտրոնային փոստով արդեն գրանցվել ես։": "EMAIL_ALREADY_REGISTERED",
    "Լրացրու էլեկտրոնային փոստն ու գաղտնաբառը։": "EMAIL_AND_PASSWORD_REQUIRED",
    "Էլեկտրոնային փոստը կամ գաղտնաբառը սխալ է։": "INVALID_CREDENTIALS",

    "This verification link is invalid, expired, or already used.": "INVALID_OR_EXPIRED_VERIFICATION_TOKEN",
    "Email verification could not be completed. Please try again.": "EMAIL_VERIFICATION_FAILED",
    "Please verify your email address before logging in.": "EMAIL_NOT_VERIFIED",
    "Email verification is required before logging in.": "EMAIL_VERIFICATION_REQUIRED",

    "Your account was created, but the verification email could not be sent. Please contact ZENIX support.": "VERIFICATION_EMAIL_SEND_FAILED",

    "Գրանցումը չհաջողվեց։": "REGISTRATION_FAILED",
    "Մուտքը չհաջողվեց։": "LOGIN_FAILED",

    "Սերվերը սխալ պատասխան է վերադարձրել։": "SERVER_INVALID_RESPONSE",
    "Գործողությունը չհաջողվեց։": "ACTION_FAILED",

    "This email verification link is invalid.": "INVALID_VERIFICATION_LINK",
    "Verifying your ZENIX email address. Please wait...": "VERIFYING_EMAIL",
    "Your email address has been verified successfully. You can now log in to ZENIX.": "EMAIL_VERIFIED",

    "Your ZENIX account was created. Check your email and verify your address before logging in.": "REGISTRATION_CHECK_EMAIL",

    "Your account was created, but the verification email was not sent. Please contact ZENIX support.": "VERIFICATION_EMAIL_NOT_SENT",

    "Գաղտնաբառերը չեն համընկնում։": "PASSWORDS_DO_NOT_MATCH",
    "Գրանցումը հաջողվեց։ Բարի գալուստ ZENIX։": "REGISTRATION_SUCCESS",
    "Մուտքը հաջողվեց։ Բարի վերադարձ։": "LOGIN_SUCCESS",
    "Գաղտնաբառի վերականգնումը դեռ միացված չէ։": "PASSWORD_RESET_UNAVAILABLE"

});

function resolveAuthMessageKey(message) {
    if (typeof message !== "string") {
        return "ACTION_FAILED";
    }

    if (Object.prototype.hasOwnProperty.call(AUTH_MESSAGES, message)) {
        return message;
    }

    if (Object.prototype.hasOwnProperty.call(AUTH_MESSAGE_ALIASES, message)) {
        return AUTH_MESSAGE_ALIASES[message];
    }

    if (/^[A-Z][A-Z0-9_]+$/.test(message)) {
        return "ACTION_FAILED";
    }

    return null;
}

function getAuthMessageText(message) {
    const languageCode =
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy";

    const key = resolveAuthMessageKey(message);

    if (key) {
        const translations = AUTH_MESSAGES[key];

        return translations[languageCode] || translations.hy;
    }

    return typeof message === "string"
        ? message
        : AUTH_MESSAGES.ACTION_FAILED.hy;
}

function renderAuthMessage() {
    if (!authMessage || activeAuthMessage === null) return;

    authMessage.hidden = false;
    authMessage.textContent = getAuthMessageText(activeAuthMessage);

    authMessage.style.color =
        activeAuthMessageError ? "#ff7777" : "#00d5ff";

    authMessage.style.marginTop = "15px";
    authMessage.style.fontSize = "13px";
    authMessage.style.textAlign = "center";
}

function showAuthMessage(message, isError = false) {
    if (!authMessage) {
        alert(getAuthMessageText(message));
        return;
    }

    activeAuthMessage = message;
    activeAuthMessageError = Boolean(isError);

    renderAuthMessage();
}

window.addEventListener(
    "zenix:languageChanged",
    renderAuthMessage
);
function setAuthLoading(button, loading, originalText) {
    if (!button) return;

    const isLoading = Boolean(loading);

    button.disabled = isLoading;
    button.style.opacity = isLoading ? "0.6" : "1";
    button.style.cursor = isLoading ? "wait" : "pointer";

    button.setAttribute("aria-busy", String(isLoading));

    const textElement = button.querySelector(".button-text");

    if (textElement) {
        if (isLoading) {
            textElement.textContent = getAuthMessageText("PLEASE_WAIT");
        } else if (textElement.hasAttribute("data-auth-i18n")) {
            const translationKey =
                textElement.getAttribute("data-auth-i18n");

            textElement.textContent =
                getAuthPageTranslation(translationKey);

        } else if (typeof originalText === "string") {
            textElement.textContent = originalText;
        }
    }
}
async function authRequest(endpoint, payload) {
    const response = await fetch(API_URL + endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });

    let data;

    try {
        data = await response.json();
    } catch {
        throw new Error("Սերվերը սխալ պատասխան է վերադարձրել։");
    }

    if (!response.ok || !data.success) {
        const errors = {
            ALL_FIELDS_REQUIRED: "Լրացրու բոլոր դաշտերը։",
            INVALID_NAME: "Անունը պետք է լինի 2-50 նիշ։",
            INVALID_EMAIL: "Էլեկտրոնային փոստը ճիշտ չէ։",
            INVALID_PASSWORD: "Գաղտնաբառը պետք է լինի առնվազն 8 նիշ։",
            EMAIL_ALREADY_REGISTERED: "Այս էլեկտրոնային փոստով արդեն գրանցվել ես։",
            EMAIL_AND_PASSWORD_REQUIRED: "Լրացրու էլեկտրոնային փոստն ու գաղտնաբառը։",
            INVALID_CREDENTIALS: "Էլեկտրոնային փոստը կամ գաղտնաբառը սխալ է։",
            INVALID_OR_EXPIRED_VERIFICATION_TOKEN: "This verification link is invalid, expired, or already used.",
            EMAIL_VERIFICATION_FAILED: "Email verification could not be completed. Please try again.",
            EMAIL_NOT_VERIFIED: "Please verify your email address before logging in.",
            EMAIL_VERIFICATION_REQUIRED: "Email verification is required before logging in.",
            VERIFICATION_EMAIL_SEND_FAILED: "Your account was created, but the verification email could not be sent. Please contact ZENIX support.",
            INVALID_OR_EXPIRED_RESET_CODE: "INVALID_OR_EXPIRED_RESET_CODE",
            TOO_MANY_REQUESTS: "TOO_MANY_REQUESTS",
            PASSWORD_RESET_UNAVAILABLE: "PASSWORD_RESET_UNAVAILABLE",            REGISTRATION_FAILED: "Գրանցումը չհաջողվեց։",
            LOGIN_FAILED: "Մուտքը չհաջողվեց։"
        };

        throw new Error(
            errors[data.error] || data.error || "Գործողությունը չհաջողվեց։"
        );
    }

    return data;
}


async function processEmailVerificationLink() {
    if (!registerForm || !authMessage) return;

    let verificationUrl;

    try {
        verificationUrl = new URL(window.location.href);
    } catch {
        return;
    }

    const verificationToken =
        verificationUrl.searchParams.get("verify");

    if (verificationToken === null) return;

    const clearVerificationTokenFromUrl = () => {
        try {
            verificationUrl.searchParams.delete("verify");

            window.history.replaceState(
                window.history.state,
                "",
                verificationUrl.pathname +
                verificationUrl.search +
                verificationUrl.hash
            );
        } catch (error) {
            console.warn(
                "ZENIX VERIFICATION URL CLEANUP ERROR:",
                error.message
            );
        }
    };

    if (!/^[A-Za-z0-9_-]{43}$/.test(verificationToken)) {
        clearVerificationTokenFromUrl();

        showAuthMessage(
            "This email verification link is invalid.",
            true
        );

        return;
    }

    const wasRegisterButtonDisabled =
        registerButton?.disabled ?? false;

    if (registerButton) {
        registerButton.disabled = true;
    }

    showAuthMessage(
        "Verifying your ZENIX email address. Please wait..."
    );

    try {
        const data = await authRequest("/api/verify-email", {
            token: verificationToken
        });

        if (data.verified !== true) {
            throw new Error("EMAIL_VERIFICATION_FAILED");
        }

        clearVerificationTokenFromUrl();

        showAuthMessage(
            "Your email address has been verified successfully. You can now log in to ZENIX."
        );

    } catch (error) {
        console.error(
            "ZENIX EMAIL VERIFICATION ERROR:",
            error.message
        );

        showAuthMessage(error.message, true);

        if (
            error.message ===
            "This verification link is invalid, expired, or already used."
        ) {
            clearVerificationTokenFromUrl();
        }

    } finally {
        if (registerButton) {
            registerButton.disabled = wasRegisterButtonDisabled;
        }
    }
}

if (registerForm) {
    processEmailVerificationLink();
}

// REGISTER


async function registerUser() {
    if (!registerForm || !registerButton) return;

    if (!registerForm.reportValidity()) return;

    const name = document.getElementById("register-name").value.trim();
    const email = document.getElementById("register-email").value.trim();
    const password = document.getElementById("register-password").value;
    const confirmPassword = document.getElementById("confirm-password").value;

    if (password !== confirmPassword) {
        showAuthMessage("Գաղտնաբառերը չեն համընկնում։", true);
        return;
    }

    const originalText = "ԳՐԱՆՑՎԵԼ <span>→</span>";

    try {
        setAuthLoading(registerButton, true, originalText);

        const data = await authRequest("/api/register", {
            name,
            email,
            password
        });

        if (data.verificationRequired === true) {
            if (data.emailSent === true) {
                showAuthMessage(
                    "Your ZENIX account was created. Check your email and verify your address before logging in."
                );
            } else {
                showAuthMessage(
                    "Your account was created, but the verification email was not sent. Please contact ZENIX support.",
                    true
                );
            }

            return;
        }

        saveAuthToken(data.token, true);
        saveAuthUser(data, true);

        showAuthMessage("Գրանցումը հաջողվեց։ Բարի գալուստ ZENIX։");

        window.location.href = "index.html";

    } catch (error) {
        console.error("ZENIX REGISTER ERROR:", error);
        showAuthMessage(error.message, true);

    } finally {
        setAuthLoading(registerButton, false, originalText);
    }
}


// LOGIN

async function loginUser() {
    if (!loginForm || !loginButton) return;

    if (!loginForm.reportValidity()) return;
    pendingVerificationEmail = null;
    if (resendVerificationButton) resendVerificationButton.hidden = true;

    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;

    const remember =
        document.getElementById("remember-me")?.checked ?? false;

    const originalText = "ՄՈՒՏՔ ԳՈՐԾԵԼ <span>→</span>";

    try {
        setAuthLoading(loginButton, true, originalText);

        const data = await authRequest("/api/login", {
            email,
            password
        });

        saveAuthToken(data.token, remember);
        saveAuthUser(data, remember);

        showAuthMessage("Մուտքը հաջողվեց։ Բարի վերադարձ։");

        window.location.href = "index.html";

    } catch (error) {
        console.error("ZENIX LOGIN ERROR:", error);

        if (resolveAuthMessageKey(error.message) === "EMAIL_NOT_VERIFIED") {
            pendingVerificationEmail = email;

            if (resendVerificationButton) {
                resendVerificationButton.textContent =
                    getAuthMessageText("RESEND_VERIFICATION_BUTTON");
                resendVerificationButton.hidden = false;
            }
        }

        showAuthMessage(error.message, true);

    } finally {
        setAuthLoading(loginButton, false, originalText);
    }
}




if (resendVerificationButton) {
    resendVerificationButton.addEventListener("click", async () => {
        const emailInput = document.getElementById("login-email");
        const email = emailInput?.value.trim().toLowerCase() || "";

        if (
            !emailInput ||
            !emailInput.checkValidity() ||
            !pendingVerificationEmail ||
            email !== pendingVerificationEmail
        ) {
            resendVerificationButton.hidden = true;
            pendingVerificationEmail = null;
            showAuthMessage("INVALID_EMAIL", true);
            return;
        }

        resendVerificationButton.disabled = true;
        resendVerificationButton.setAttribute("aria-busy", "true");
        resendVerificationButton.textContent =
            getAuthMessageText("PLEASE_WAIT");

        try {
            await authRequest("/api/resend-verification", { email });

            showAuthMessage(
                "VERIFICATION_RESEND_ACCEPTED",
                false
            );

        } catch (error) {
            console.error("ZENIX VERIFICATION RESEND ERROR:", error.message);
            showAuthMessage(error.message, true);

        } finally {
            resendVerificationButton.disabled = false;
            resendVerificationButton.removeAttribute("aria-busy");
            resendVerificationButton.textContent =
                getAuthMessageText("RESEND_VERIFICATION_BUTTON");
        }
    });

    window.addEventListener("zenix:languageChanged", () => {
        if (
            !resendVerificationButton.hidden &&
            !resendVerificationButton.disabled
        ) {
            resendVerificationButton.textContent =
                getAuthMessageText("RESEND_VERIFICATION_BUTTON");
        }
    });
}

const resendLoginEmailInput = document.getElementById("login-email");

if (resendLoginEmailInput) {
    resendLoginEmailInput.addEventListener("input", () => {
        if (
            pendingVerificationEmail &&
            resendLoginEmailInput.value.trim().toLowerCase() !== pendingVerificationEmail
        ) {
            pendingVerificationEmail = null;

            if (resendVerificationButton) {
                resendVerificationButton.hidden = true;
            }
        }
    });
}

if (loginForm) {
    loginForm.addEventListener("submit", event => {
        event.preventDefault();
        loginUser();
    });
}

if (registerForm) {
    registerForm.addEventListener("submit", event => {
        event.preventDefault();
        registerUser();
    });
}

function clearAuthMessage() {
    activeAuthMessage = null;
    activeAuthMessageError = false;

    if (authMessage) {
        authMessage.hidden = true;
        authMessage.textContent = "";
    }
}

function setPasswordResetDescription(key) {
    const description = document.getElementById("password-reset-description");
    if (!description) return;

    description.setAttribute("data-auth-i18n", key);
    description.textContent = getAuthPageTranslation(key);
}

function openPasswordReset() {
    const authCard = document.querySelector(".auth-card");
    const panel = document.getElementById("password-reset-panel");
    const requestForm = document.getElementById("password-reset-request-form");
    const completeForm = document.getElementById("password-reset-complete-form");
    const requestEmail = document.getElementById("password-reset-request-email");
    const loginEmail = document.getElementById("login-email");

    if (!authCard || !panel || !requestForm || !completeForm) return;

    clearAuthMessage();
    completeForm.reset();
    requestForm.hidden = false;
    completeForm.hidden = true;
    panel.hidden = false;
    authCard.classList.add("password-reset-active");
    setPasswordResetDescription("password.reset.description");

    if (requestEmail && !requestEmail.value && loginEmail?.value) {
        requestEmail.value = loginEmail.value.trim();
    }

    requestEmail?.focus();
}

function closePasswordReset(clearMessage = true) {
    const authCard = document.querySelector(".auth-card");
    const panel = document.getElementById("password-reset-panel");
    const requestForm = document.getElementById("password-reset-request-form");
    const completeForm = document.getElementById("password-reset-complete-form");
    const loginTab = document.getElementById("login-tab");

    if (panel) panel.hidden = true;
    authCard?.classList.remove("password-reset-active");
    if (loginTab) loginTab.checked = true;

    requestForm?.reset();
    completeForm?.reset();

    if (clearMessage) clearAuthMessage();
}

const forgotPasswordLink = document.getElementById("forgot-password");
if (forgotPasswordLink) {
    forgotPasswordLink.addEventListener("click", event => {
        event.preventDefault();
        openPasswordReset();
    });
}

const passwordResetRequestForm = document.getElementById("password-reset-request-form");
if (passwordResetRequestForm) {
    passwordResetRequestForm.addEventListener("submit", async event => {
        event.preventDefault();

        const emailInput = document.getElementById("password-reset-request-email");
        const sendButton = document.getElementById("password-reset-send-button");
        const completeForm = document.getElementById("password-reset-complete-form");
        const emailDisplay = document.getElementById("password-reset-email-display");
        const codeInput = document.getElementById("password-reset-code");

        if (!emailInput || !sendButton || !completeForm) return;

        emailInput.value = emailInput.value.trim();
        if (!passwordResetRequestForm.reportValidity()) return;

        const email = emailInput.value.trim().toLowerCase();

        try {
            setAuthLoading(sendButton, true);

            const data = await authRequest("/api/forgot-password", { email });

            if (emailDisplay) emailDisplay.textContent = email;

            passwordResetRequestForm.hidden = true;
            completeForm.hidden = false;
            setPasswordResetDescription("password.reset.codeDescription");

            showAuthMessage(
                data.messageCode || "PASSWORD_RESET_REQUEST_ACCEPTED",
                false
            );

            codeInput?.focus();

        } catch (error) {
            console.error("ZENIX PASSWORD RESET REQUEST ERROR:", error.message);
            showAuthMessage(error.message, true);

        } finally {
            setAuthLoading(sendButton, false);
        }
    });
}

const passwordResetCompleteForm = document.getElementById("password-reset-complete-form");
if (passwordResetCompleteForm) {
    passwordResetCompleteForm.addEventListener("submit", async event => {
        event.preventDefault();

        const emailInput = document.getElementById("password-reset-request-email");
        const codeInput = document.getElementById("password-reset-code");
        const passwordInput = document.getElementById("password-reset-new-password");
        const confirmInput = document.getElementById("password-reset-confirm-password");
        const submitButton = document.getElementById("password-reset-submit-button");

        if (!emailInput || !codeInput || !passwordInput || !confirmInput || !submitButton) return;
        if (!passwordResetCompleteForm.reportValidity()) return;

        if (passwordInput.value !== confirmInput.value) {
            showAuthMessage("PASSWORDS_DO_NOT_MATCH", true);
            confirmInput.focus();
            return;
        }

        const email = emailInput.value.trim().toLowerCase();
        const code = codeInput.value.trim();
        const newPassword = passwordInput.value;

        try {
            setAuthLoading(submitButton, true);

            const data = await authRequest("/api/reset-password", {
                email,
                code,
                newPassword
            });

            const loginEmail = document.getElementById("login-email");
            const loginPassword = document.getElementById("login-password");

            if (loginEmail) loginEmail.value = email;
            if (loginPassword) loginPassword.value = "";

            closePasswordReset(false);
            showAuthMessage(
                data.messageCode || "PASSWORD_RESET_COMPLETED",
                false
            );

        } catch (error) {
            console.error("ZENIX PASSWORD RESET COMPLETION ERROR:", error.message);
            showAuthMessage(error.message, true);

        } finally {
            setAuthLoading(submitButton, false);
        }
    });
}

const passwordResetChangeEmail = document.getElementById("password-reset-change-email");
if (passwordResetChangeEmail) {
    passwordResetChangeEmail.addEventListener("click", () => {
        const requestForm = document.getElementById("password-reset-request-form");
        const completeForm = document.getElementById("password-reset-complete-form");
        const emailInput = document.getElementById("password-reset-request-email");

        if (!requestForm || !completeForm) return;

        completeForm.reset();
        completeForm.hidden = true;
        requestForm.hidden = false;
        setPasswordResetDescription("password.reset.description");
        clearAuthMessage();
        emailInput?.focus();
    });
}

const passwordResetBack = document.getElementById("password-reset-back");
if (passwordResetBack) {
    passwordResetBack.addEventListener("click", () => {
        closePasswordReset(true);
    });
}
// ==========================================
// ROBOT ANIMATIONS
// ==========================================

function startTalking() {
    if (talking) return;

    talking = true;

    try {
        mouth?.classList?.add("talking");
        robot?.classList?.add("talking");
    } catch (error) {
        console.warn("ZENIX START TALKING ERROR:", error);
    }
}

function stopTalking() {
    talking = false;

    try {
        mouth?.classList?.remove("talking");
        robot?.classList?.remove("talking");
    } catch (error) {
        console.warn("ZENIX STOP TALKING ERROR:", error);
    }
}
function robotTalk() {
    try {
        startTalking();

        // Անվտանգ, նախապես սկզբնավորված timer՝ առանց չհայտարարված փոփոխականի։
        if (window.ZENIX_ROBOT_TALK_TIMER !== null &&
            window.ZENIX_ROBOT_TALK_TIMER !== undefined) {
            clearTimeout(window.ZENIX_ROBOT_TALK_TIMER);
        }

        window.ZENIX_ROBOT_TALK_TIMER = setTimeout(() => {
            window.ZENIX_ROBOT_TALK_TIMER = null;

            try {
                stopTalking();
            } catch (error) {
                console.warn("ZENIX STOP TALKING ERROR:", error);
            }
        }, 1800);

    } catch (error) {
        console.warn("ZENIX ROBOT TALK ERROR:", error);
    }
}
function waveRobot() {
    if (!robot) return;

    robot.classList.remove("waving");

    void robot.offsetWidth;

    robot.classList.add("waving");

    setTimeout(() => {
        robot.classList.remove("waving");
    }, 3400);
}


function checkGreeting(text) {
    if (typeof text !== "string" || !text.trim()) {
        return false;
    }

    const normalized = text
        .toLowerCase()
        .normalize("NFC")
        .replace(/[!?.,՝։՞՜]/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    const greetings = [
        "բարև",
        "բարեւ",
        "բարև ձեզ",
        "բարեւ ձեզ",
        "բարև զենիքս",
        "բարև zenix",
        "ողջույն",
        "ողջույն ձեզ",
        "hello",
        "hi",
        "hey",
        "privet",
        "привет",
        "здравствуйте"
    ];

    return greetings.some(greeting =>
        normalized === greeting ||
        normalized.startsWith(greeting + " ")
    );
}


// ==========================================
// CHAT MESSAGES
// ==========================================


function appendInlineMarkdown(container, text) {
    const source = String(text ?? "");

    const pattern = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)/g;

    let lastIndex = 0;
    let match;

    while ((match = pattern.exec(source)) !== null) {
        if (match.index > lastIndex) {
            container.appendChild(
                document.createTextNode(
                    source.slice(lastIndex, match.index)
                )
            );
        }

        const token = match[0];
        let element;
        let content;

        if (token.startsWith("`")) {
            element = document.createElement("code");
            content = token.slice(1, -1);
        } else if (token.startsWith("**")) {
            element = document.createElement("strong");
            content = token.slice(2, -2);
        } else {
            element = document.createElement("em");
            content = token.slice(1, -1);
        }

        element.textContent = content;
        container.appendChild(element);

        lastIndex = pattern.lastIndex;
    }

    if (lastIndex < source.length) {
        container.appendChild(
            document.createTextNode(source.slice(lastIndex))
        );
    }
}


function renderMessageMarkdown(container, text) {
    const lines = String(text ?? "")
        .replace(/\r\n?/g, "\n")
        .split("\n");

    let paragraphLines = [];
    let currentList = null;
    let codeLines = null;

    function flushParagraph() {
        if (!paragraphLines.length) return;

        const paragraph = document.createElement("p");
        paragraph.className = "message-paragraph";

        paragraphLines.forEach((line, index) => {
            if (index > 0) {
                paragraph.appendChild(
                    document.createElement("br")
                );
            }

            appendInlineMarkdown(paragraph, line);
        });

        container.appendChild(paragraph);
        paragraphLines = [];
    }

    function endList() {
        currentList = null;
    }

    function addCodeBlock() {
        const pre = document.createElement("pre");
        const code = document.createElement("code");

        pre.className = "message-code-block";
        code.textContent = codeLines.join("\n");

        pre.appendChild(code);
        container.appendChild(pre);

        codeLines = null;
    }

    for (const line of lines) {

        // CODE BLOCKS

        if (codeLines !== null) {
            if (/^\s*```/.test(line)) {
                addCodeBlock();
            } else {
                codeLines.push(line);
            }

            continue;
        }

        if (/^\s*```/.test(line)) {
            flushParagraph();
            endList();
            codeLines = [];
            continue;
        }

        // EMPTY LINE

        if (!line.trim()) {
            flushParagraph();
            endList();
            continue;
        }

        // HEADINGS

        const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);

        if (headingMatch) {
            flushParagraph();
            endList();

            const level = headingMatch[1].length;
            const heading = document.createElement(`h${level}`);

            heading.className = "message-heading";

            appendInlineMarkdown(
                heading,
                headingMatch[2]
            );

            container.appendChild(heading);
            continue;
        }

        // HORIZONTAL RULE

        if (/^(\*\s*){3,}$|^(-\s*){3,}$|^_{3,}$/.test(line.trim())) {
            flushParagraph();
            endList();

            container.appendChild(
                document.createElement("hr")
            );

            continue;
        }

        // UNORDERED LIST

        const bulletMatch = line.match(/^\s*[*+-]\s+(.+)$/);

        // ORDERED LIST

        const orderedMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);

        if (bulletMatch || orderedMatch) {
            flushParagraph();

            const type = bulletMatch ? "ul" : "ol";

            if (
                !currentList ||
                currentList.tagName.toLowerCase() !== type
            ) {
                endList();

                currentList = document.createElement(type);
                currentList.className = "message-list";

                container.appendChild(currentList);
            }

            const item = document.createElement("li");

            appendInlineMarkdown(
                item,
                bulletMatch
                    ? bulletMatch[1]
                    : orderedMatch[1]
            );

            currentList.appendChild(item);
            continue;
        }

        // BLOCKQUOTE

        const quoteMatch = line.match(/^\s*>\s?(.*)$/);

        if (quoteMatch) {
            flushParagraph();
            endList();

            const quote = document.createElement("blockquote");

            appendInlineMarkdown(
                quote,
                quoteMatch[1]
            );

            container.appendChild(quote);
            continue;
        }

        // NORMAL TEXT

        endList();
        paragraphLines.push(line);
    }

    flushParagraph();

    if (codeLines !== null) {
        addCodeBlock();
    }
}


function clearChatMessages() {
    if (!messages) return;

    messages.querySelectorAll(".message").forEach(message => {
        const urls = message._zenixObjectUrls;

        if (Array.isArray(urls)) {
            urls.forEach(url => {
                try {
                    URL.revokeObjectURL(url);
                } catch (error) {
                    console.warn("ZENIX OBJECT URL CLEANUP:", error);
                }
            });
        }

        message._zenixObjectUrls = [];
    });

    messages.replaceChildren();
}

function rememberMessageObjectUrl(message, blob) {
    const url = URL.createObjectURL(blob);

    if (!Array.isArray(message._zenixObjectUrls)) {
        message._zenixObjectUrls = [];
    }

    message._zenixObjectUrls.push(url);
    return url;
}

function getChatAttachmentLabels() {
    const language = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
    ).slice(0, 2).toLowerCase();

    const labels = {
        hy: {
            heading: "\u{53f}\u{581}\u{57e}\u{561}\u{56e}\u{20}\u{586}\u{561}\u{575}\u{56c}\u{565}\u{580}",
            preview: "\u{546}\u{561}\u{56d}\u{561}\u{564}\u{56b}\u{57f}\u{565}\u{56c}",
            prepare: "\u{546}\u{565}\u{580}\u{562}\u{565}\u{57c}\u{576}\u{565}\u{56c}",
            download: "\u{546}\u{565}\u{580}\u{562}\u{565}\u{57c}\u{576}\u{565}\u{56c}",
            loading: "\u{532}\u{565}\u{57c}\u{576}\u{57e}\u{578}\u{582}\u{574}\u{20}\u{567}\u{2e}\u{2e}\u{2e}",
            retry: "\u{53f}\u{580}\u{56f}\u{56b}\u{576}\u{20}\u{583}\u{578}\u{580}\u{571}\u{565}\u{56c}"
        },
        en: {
            heading: "Attached files",
            preview: "Preview",
            prepare: "Download",
            download: "Download",
            loading: "Loading...",
            retry: "Try again"
        },
        ru: {
            heading: "\u{41f}\u{440}\u{438}\u{43a}\u{440}\u{435}\u{43f}\u{43b}\u{451}\u{43d}\u{43d}\u{44b}\u{435}\u{20}\u{444}\u{430}\u{439}\u{43b}\u{44b}",
            preview: "\u{41f}\u{440}\u{435}\u{434}\u{43f}\u{440}\u{43e}\u{441}\u{43c}\u{43e}\u{442}\u{440}",
            prepare: "\u{421}\u{43a}\u{430}\u{447}\u{430}\u{442}\u{44c}",
            download: "\u{421}\u{43a}\u{430}\u{447}\u{430}\u{442}\u{44c}",
            loading: "\u{417}\u{430}\u{433}\u{440}\u{443}\u{437}\u{43a}\u{430}\u{2e}\u{2e}\u{2e}",
            retry: "\u{41f}\u{43e}\u{432}\u{442}\u{43e}\u{440}\u{438}\u{442}\u{44c}"
        }
    };

    return labels[language] || labels.hy;
}

function renderMessageAttachments(message, attachments, chatId = sessionId) {
    const uuidPattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        !message ||
        !Array.isArray(attachments) ||
        typeof chatId !== "string" ||
        !uuidPattern.test(chatId)
    ) {
        return;
    }

    const validAttachments = attachments.filter(item =>
        item &&
        typeof item === "object" &&
        uuidPattern.test(item.id) &&
        typeof item.name === "string" &&
        typeof item.mimeType === "string" &&
        Number.isSafeInteger(item.size) &&
        item.size > 0 &&
        ["image", "document", "video"].includes(item.kind)
    );

    if (validAttachments.length === 0) return;

    const labels = getChatAttachmentLabels();

    const container = document.createElement("div");
    container.className =
        "zenix-attachment-list zenix-message-attachments";

    const heading = document.createElement("div");
    heading.className = "zenix-attachment-heading";
    heading.textContent =
        labels.heading + " (" + validAttachments.length + ")";

    container.appendChild(heading);

    async function fetchStoredAttachment(attachment) {
        const token = getAuthToken();

        const url =
            API_URL +
            "/api/chats/" +
            encodeURIComponent(chatId) +
            "/attachments/" +
            encodeURIComponent(attachment.id);

        const response = await fetch(url, {
            method: "GET",
            headers: {
                "Authorization": "Bearer " + token
            }
        });

        if (response.status === 401) {
            logoutUser();
            throw new Error("AUTH_REQUIRED");
        }

        if (!response.ok) {
            throw new Error("ATTACHMENT_DOWNLOAD_FAILED");
        }

        return response.blob();
    }

    validAttachments.forEach(attachment => {
        const card = document.createElement("div");
        card.className = "zenix-attachment-item";

        const media = document.createElement("div");
        media.className = "zenix-attachment-media";

        const extension =
            attachment.name.split(".").pop().toUpperCase().slice(0, 8);

        const fileIcon = document.createElement("span");
        fileIcon.className = "zenix-attachment-file-icon";
        fileIcon.textContent = extension || "FILE";

        media.appendChild(fileIcon);

        const details = document.createElement("div");
        details.className = "zenix-attachment-details";

        const name = document.createElement("span");
        name.className = "zenix-attachment-name";
        name.textContent = attachment.name;
        name.title = attachment.name;

        const size = document.createElement("small");
        size.textContent = formatChatFileSize(attachment.size);

        details.append(name, size);
        card.append(media, details);

        if (attachment.kind === "image") {
            void fetchStoredAttachment(attachment)
                .then(blob => {
                    if (!message.isConnected && !message.parentNode) return;

                    const objectUrl =
                        rememberMessageObjectUrl(message, blob);

                    const image = document.createElement("img");
                    image.src = objectUrl;
                    image.alt = attachment.name;
                    image.loading = /^generated-image-/i.test(attachment.name) ? "eager" : "lazy";
                    media.replaceChildren(image);

                    const downloadLink = document.createElement("a");
                    downloadLink.className =
                        "zenix-message-attachment-action";
                    downloadLink.href = objectUrl;
                    downloadLink.download = attachment.name;
                    downloadLink.textContent = labels.download;
                    downloadLink.setAttribute(
                        "aria-label",
                        labels.download + ": " + attachment.name
                    );
                    card.appendChild(downloadLink);
                })
                .catch(error => {
                    console.warn(
                        "ZENIX IMAGE ATTACHMENT ERROR:",
                        error.message
                    );
                });

        } else {
            const action = document.createElement("button");
            action.type = "button";
            action.className = "zenix-message-attachment-action";

            action.textContent = attachment.kind === "video"
                ? labels.preview
                : labels.prepare;

            action.addEventListener("click", async () => {
                if (action.disabled) return;

                action.disabled = true;
                action.textContent = labels.loading;

                try {
                    const blob =
                        await fetchStoredAttachment(attachment);

                    if (!message.isConnected) return;

                    const objectUrl =
                        rememberMessageObjectUrl(message, blob);

                    if (attachment.kind === "video") {
                        const video = document.createElement("video");

                        video.className =
                            "zenix-message-video-preview";

                        video.controls = true;
                        video.preload = "metadata";
                        video.src = objectUrl;

                        card.appendChild(video);
                        action.remove();

                    } else {
                        const link = document.createElement("a");

                        link.className =
                            "zenix-message-attachment-action";

                        link.href = objectUrl;
                        link.download = attachment.name;
                        link.textContent = labels.download;

                        action.replaceWith(link);
                    }

                } catch (error) {
                    console.error(
                        "ZENIX ATTACHMENT ACTION ERROR:",
                        error
                    );

                    if (message.isConnected) {
                        action.disabled = false;
                        action.textContent = labels.retry;
                    }
                }
            });

            card.appendChild(action);
        }

        container.appendChild(card);
    });

        const pendingContainer = message.querySelector(
        ".zenix-message-attachments"
    );

    if (pendingContainer) {
        pendingContainer.replaceWith(container);
    } else {
        message.appendChild(container);
    }
}


function renderPendingMessageAttachments(message, selectedItems) {
    if (!message || !Array.isArray(selectedItems)) return;

    const items = selectedItems.filter(item =>
        item &&
        item.file instanceof File
    );

    if (items.length === 0) return;

    const labels = getChatAttachmentLabels();

    const container = document.createElement("div");
    container.className =
        "zenix-attachment-list zenix-message-attachments zenix-message-attachments-pending";

    const heading = document.createElement("div");
    heading.className = "zenix-attachment-heading";
    heading.textContent = labels.heading + " (" + items.length + ")";

    container.appendChild(heading);

    items.forEach(item => {
        const file = item.file;

        const card = document.createElement("div");
        card.className = "zenix-attachment-item";

        const media = document.createElement("div");
        media.className = "zenix-attachment-media";

        const extension = file.name
            .split(".")
            .pop()
            .toUpperCase()
            .slice(0, 8);

        const icon = document.createElement("span");
        icon.className = "zenix-attachment-file-icon";
        icon.textContent = extension || "FILE";

        media.appendChild(icon);

        if (item.kind === "image" && item.url) {
            const image = document.createElement("img");
            image.src = item.url;
            image.alt = file.name;
            image.loading = "eager";
            media.replaceChildren(image);
        } else if (item.kind === "video" && item.url) {
            const video = document.createElement("video");
            video.src = item.url;
            video.controls = true;
            video.preload = "metadata";
            media.replaceChildren(video);
        }

        const details = document.createElement("div");
        details.className = "zenix-attachment-details";

        const name = document.createElement("span");
        name.className = "zenix-attachment-name";
        name.textContent = file.name;
        name.title = file.name;

        const size = document.createElement("small");
        size.textContent = formatChatFileSize(file.size);

        details.append(name, size);
        card.append(media, details);
        container.appendChild(card);
    });

    const existing = message.querySelector(
        ".zenix-message-attachments"
    );

    if (existing) {
        existing.replaceWith(container);
    } else {
        message.appendChild(container);
    }
}


function createMessageElement(text, sender = "bot", attachments = [], chatId = sessionId) {
    const message = document.createElement("div");

    message.className = sender === "user"
        ? "message user-message"
        : "message";

    if (sender === "user") {
        message.textContent = String(text ?? "");
    } else {
        message.classList.add("message-markdown");

        renderMessageMarkdown(message, text);
    }

    renderMessageAttachments(message, attachments, chatId);

    return message;
}


function addMessage(text, sender = "bot", attachments = [], chatId = sessionId) {
    if (!messages) return null;

    const message = createMessageElement(text, sender, attachments, chatId);

    messages.appendChild(message);
    messages.scrollTop = messages.scrollHeight;

    return message;
}

function showLoading() {
    if (!messages) return null;

    const loading = document.createElement("div");

    loading.className = "message loading-message";

    const currentLanguage = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
    ).slice(0, 2).toLowerCase();

    const loadingTexts = {
        hy: "ZENIX-ը մտածում է... 💙",
        en: "ZENIX is thinking... 💙",
        ru: "ZENIX думает... 💙"
    };

    loading.textContent =
        loadingTexts[currentLanguage] || loadingTexts.hy;

    messages.appendChild(loading);
    messages.scrollTop = messages.scrollHeight;

    return loading;
}


// ==========================================
// AUDIO UTILITIES
// ==========================================

function base64ToWav(base64, sampleRate = 24000) {
    if (typeof base64 !== "string" || !base64.trim()) {
        throw new Error("INVALID_AUDIO_BASE64");
    }

    if (
        !Number.isInteger(sampleRate) ||
        sampleRate < 1 ||
        sampleRate > 384000
    ) {
        throw new Error("INVALID_AUDIO_SAMPLE_RATE");
    }

    let binary;

    try {
        binary = atob(base64.replace(/\s/g, ""));
    } catch (error) {
        throw new Error("INVALID_AUDIO_BASE64");
    }

    const length = binary.length;

    if (length === 0 || length % 2 !== 0) {
        throw new Error("INVALID_PCM_AUDIO_LENGTH");
    }

    if (length > 0xFFFFFFFF - 36) {
        throw new Error("AUDIO_FILE_TOO_LARGE");
    }

    const buffer = new ArrayBuffer(44 + length);
    const view = new DataView(buffer);

    function writeString(offset, value) {
        for (let i = 0; i < value.length; i++) {
            view.setUint8(offset + i, value.charCodeAt(i));
        }
    }

    writeString(0, "RIFF");
    view.setUint32(4, 36 + length, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, length, true);

    for (let i = 0; i < length; i++) {
        view.setUint8(44 + i, binary.charCodeAt(i));
    }

    return new Blob([buffer], {
        type: "audio/wav"
    });
}


// ==========================================
// BROWSER VOICE FALLBACK
// ==========================================

function waitForBrowserVoice(synthesis, languageCode, selectedLanguage, timeoutMs = 1800) {
    const findVoice = () => {
        const voices = synthesis.getVoices();
        const requested = selectedLanguage.toLowerCase();
        const languagePrefix = languageCode.toLowerCase();

        return voices.find(voice =>
            String(voice.lang || "").toLowerCase() === requested
        ) || voices.find(voice => {
            const voiceLanguage = String(voice.lang || "").toLowerCase();
            return voiceLanguage === languagePrefix ||
                voiceLanguage.startsWith(languagePrefix + "-");
        }) || null;
    };

    return new Promise(resolve => {
        let settled = false;
        let timeoutId = null;
        let previousHandler = null;
        let fallbackHandler = null;

        const cleanup = () => {
            if (timeoutId !== null) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }

            try {
                if (typeof synthesis.removeEventListener === "function") {
                    synthesis.removeEventListener("voiceschanged", handleVoicesChanged);
                } else if (fallbackHandler && synthesis.onvoiceschanged === fallbackHandler) {
                    synthesis.onvoiceschanged = previousHandler;
                }
            } catch (error) {
                console.warn("ZENIX VOICE EVENT CLEANUP ERROR:", error);
            }
        };

        const finish = voice => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(voice || null);
        };

        const handleVoicesChanged = () => {
            try {
                const voice = findVoice();
                if (voice) finish(voice);
            } catch (error) {
                finish(null);
            }
        };

        try {
            const immediateVoice = findVoice();
            if (immediateVoice) {
                resolve(immediateVoice);
                return;
            }

            if (typeof synthesis.addEventListener === "function") {
                synthesis.addEventListener("voiceschanged", handleVoicesChanged);
            } else {
                previousHandler = synthesis.onvoiceschanged;
                fallbackHandler = event => {
                    if (typeof previousHandler === "function") {
                        try {
                            previousHandler.call(synthesis, event);
                        } catch (error) {
                            console.warn("ZENIX PREVIOUS VOICE HANDLER ERROR:", error);
                        }
                    }
                    handleVoicesChanged();
                };
                synthesis.onvoiceschanged = fallbackHandler;
            }

            timeoutId = setTimeout(() => {
                try {
                    finish(findVoice());
                } catch (error) {
                    finish(null);
                }
            }, timeoutMs);

            // Re-check after subscribing to avoid missing a voiceschanged event.
            handleVoicesChanged();
        } catch (error) {
            finish(null);
        }
    });
}

function stopBrowserSpeechOutput() {
    browserSpeechGeneration += 1;

    const finishCurrentSpeech = activeBrowserSpeechFinish;
    activeBrowserSpeechFinish = null;

    if (typeof finishCurrentSpeech === "function") {
        try {
            finishCurrentSpeech();
        } catch (error) {
            console.warn("ZENIX BROWSER SPEECH FINISH ERROR:", error);
        }
    }

    activeBrowserUtterance = null;

    try {
        if (
            "speechSynthesis" in window &&
            typeof window.speechSynthesis.cancel === "function"
        ) {
            window.speechSynthesis.cancel();
        }
    } catch (error) {
        console.warn("ZENIX BROWSER VOICE STOP ERROR:", error);
    }

    stopTalking();
}

async function speakWithBrowser(text) {
    if (typeof text !== "string" || !text.trim()) {
        throw new Error("INVALID_SPEECH_TEXT");
    }

    if (
        !("speechSynthesis" in window) ||
        typeof SpeechSynthesisUtterance === "undefined"
    ) {
        throw new Error("BROWSER_SPEECH_NOT_SUPPORTED");
    }

    const synthesis = window.speechSynthesis;
    // Detect the dominant script in the reply before using the UI language.
    const siteLanguage = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
    ).slice(0, 2).toLowerCase();

    const scriptCounts = {
        hy: (text.match(/[\u0531-\u0556\u0561-\u0587]/g) || []).length,
        ru: (text.match(/[\u0400-\u04FF]/g) || []).length,
        en: (text.match(/[A-Za-z]/g) || []).length
    };

    const rankedLanguages = Object.entries(scriptCounts)
        .sort((a, b) => b[1] - a[1]);

    const detectedLanguage =
        rankedLanguages[0][1] > 0 &&
        rankedLanguages[0][1] > rankedLanguages[1][1]
            ? rankedLanguages[0][0]
            : null;

    const currentLanguage = detectedLanguage || siteLanguage;

    const voiceLanguages = {
        hy: "hy-AM",
        en: "en-US",
        ru: "ru-RU"
    };

    const selectedLanguage = voiceLanguages[currentLanguage] || "hy-AM";

    // Stop any older browser utterance before waiting for the requested voice.
    stopBrowserSpeechOutput();
    const requestGeneration = browserSpeechGeneration;

    const selectedVoice = await waitForBrowserVoice(
        synthesis,
        currentLanguage,
        selectedLanguage
    );

    if (
        requestGeneration !== browserSpeechGeneration ||
        !ZENIX_VOICE_OUTPUT_ENABLED
    ) {
        return;
    }

    if (!selectedVoice) {
        throw new Error(
            currentLanguage === "hy"
                ? "ARMENIAN_BROWSER_VOICE_NOT_AVAILABLE"
                : "BROWSER_VOICE_NOT_AVAILABLE"
        );
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = selectedLanguage;
    utterance.voice = selectedVoice;

    return new Promise((resolve, reject) => {
        let completed = false;

        const finish = (error = null) => {
            if (completed) return;
            completed = true;

            utterance.onstart = null;
            utterance.onend = null;
            utterance.onerror = null;

            if (activeBrowserUtterance === utterance) {
                activeBrowserUtterance = null;
            }

            if (activeBrowserSpeechFinish === finish) {
                activeBrowserSpeechFinish = null;
            }

            stopTalking();

            if (error) reject(error);
            else resolve();
        };

        activeBrowserUtterance = utterance;
        activeBrowserSpeechFinish = finish;

        utterance.onstart = () => {
            if (
                requestGeneration !== browserSpeechGeneration ||
                !ZENIX_VOICE_OUTPUT_ENABLED
            ) {
                finish();
                try { synthesis.cancel(); } catch (error) {
                    console.warn("ZENIX BROWSER SPEECH CANCEL ERROR:", error);
                }
                return;
            }
            startTalking();
        };

        utterance.onend = () => finish();

        utterance.onerror = event => {
            finish(new Error(event.error || "BROWSER_SPEECH_ERROR"));
        };

        try {
            synthesis.speak(utterance);
        } catch (error) {
            finish(error);
        }
    });
}

// MAIN ZENIX VOICE
// ==========================================


function stopVoiceOutput() {
    activeVoiceReplyGeneration += 1;

    const currentAudio = activeVoiceAudio;
    activeVoiceAudio = null;

    if (currentAudio) {
        try {
            currentAudio.pause();
            currentAudio.currentTime = 0;
        } catch (error) {
            console.warn("ZENIX VOICE STOP ERROR:", error);
        }

        if (typeof currentAudio.onended === "function") {
            currentAudio.onended();
        }
    }

    stopBrowserSpeechOutput();
    stopTalking();
}

async function speakReply(text) {
    if (!ZENIX_VOICE_OUTPUT_ENABLED) return;

    // A new reply supersedes any older Gemini or browser speech operation.
    stopVoiceOutput();
    const requestGeneration = activeVoiceReplyGeneration;

    let audioUrl = null;
    let audio = null;

    try {
        if (typeof text !== "string" || !text.trim()) {
            throw new Error("INVALID_SPEECH_TEXT");
        }

        const token = getAuthToken();

        const response = await fetch(API_URL + "/api/speech", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },
            body: JSON.stringify({ text })
        });

        if (
            !ZENIX_VOICE_OUTPUT_ENABLED ||
            requestGeneration !== activeVoiceReplyGeneration
        ) return;

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const responseText = await response.text();

        if (
            !ZENIX_VOICE_OUTPUT_ENABLED ||
            requestGeneration !== activeVoiceReplyGeneration
        ) return;

        let data;
        try {
            data = responseText ? JSON.parse(responseText) : null;
        } catch (error) {
            throw new Error("SPEECH_INVALID_JSON");
        }

        if (!response.ok) {
            throw new Error(data?.error || "SPEECH_API_ERROR");
        }

        if (
            !data ||
            typeof data.audio !== "string" ||
            !data.audio.trim()
        ) {
            throw new Error("INVALID_AUDIO_DATA");
        }

        const mimeType = String(data.mimeType || "").toLowerCase();
        let audioBlob;

        if (mimeType.includes("wav")) {
            const binary = atob(data.audio);
            const bytes = new Uint8Array(binary.length);

            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }

            audioBlob = new Blob([bytes], { type: "audio/wav" });
        } else {
            const match = mimeType.match(/rate=(\d+)/i);
            const sampleRate = match ? Number(match[1]) : 24000;
            audioBlob = base64ToWav(data.audio, sampleRate);
        }

        if (!audioBlob || !audioBlob.size) {
            throw new Error("INVALID_AUDIO_BLOB");
        }

        if (
            !ZENIX_VOICE_OUTPUT_ENABLED ||
            requestGeneration !== activeVoiceReplyGeneration
        ) return;

        audioUrl = URL.createObjectURL(audioBlob);
        audio = new Audio(audioUrl);
        activeVoiceAudio = audio;

        await new Promise((resolve, reject) => {
            let completed = false;

            const finish = (error = null) => {
                if (completed) return;
                completed = true;

                if (activeVoiceAudio === audio) {
                    activeVoiceAudio = null;
                }

                audio.onended = null;
                audio.onerror = null;

                if (error) reject(error);
                else resolve();
            };

            audio.onended = () => finish();
            audio.onerror = () => finish(new Error("AUDIO_PLAYBACK_FAILED"));

            audio.play()
                .then(() => {
                    if (
                        ZENIX_VOICE_OUTPUT_ENABLED &&
                        requestGeneration === activeVoiceReplyGeneration &&
                        activeVoiceAudio === audio
                    ) {
                        startTalking();
                    }
                })
                .catch(error => finish(error));
        });
    } catch (error) {
        if (
            !ZENIX_VOICE_OUTPUT_ENABLED ||
            requestGeneration !== activeVoiceReplyGeneration
        ) return;

        console.warn(
            "GEMINI VOICE UNAVAILABLE. USING BROWSER VOICE:",
            error.message
        );

        try {
            await speakWithBrowser(text);
        } catch (browserError) {
            if (
                !ZENIX_VOICE_OUTPUT_ENABLED ||
                requestGeneration !== activeVoiceReplyGeneration
            ) return;

            console.error("BROWSER VOICE ERROR:", browserError);
            addMessage("ZENIX-ը չկարողացավ խոսել։ Փորձիր կրկին 💙");
        }
    } finally {
        if (requestGeneration === activeVoiceReplyGeneration) {
            stopTalking();
        }

        if (audio) {
            if (activeVoiceAudio === audio) {
                activeVoiceAudio = null;
            }

            audio.onended = null;
            audio.onerror = null;

            try {
                audio.pause();
                audio.removeAttribute("src");
                audio.load();
            } catch (cleanupError) {
                console.warn("ZENIX AUDIO CLEANUP ERROR:", cleanupError);
            }
        }

        if (audioUrl) {
            URL.revokeObjectURL(audioUrl);
        }
    }
}

// SEND MESSAGE
// ==========================================



function addChatRequestRetryButton(errorMessageElement, request) {
    if (!errorMessageElement || !request) return;

    const labels = getChatAttachmentLabels();
    const retryButton = document.createElement("button");

    retryButton.type = "button";
    retryButton.className = "zenix-message-attachment-action";
    retryButton.textContent = labels.retry;
    retryButton.style.marginTop = "8px";

    retryButton.addEventListener("click", () => {
        if (
            retryButton.disabled ||
            busy ||
            pendingChatRequest !== request ||
            request.chatId !== sessionId
        ) {
            return;
        }

        retryButton.disabled = true;
        void sendMessage(request.source, request);
    });

    errorMessageElement.appendChild(retryButton);
    request.errorMessageElement = errorMessageElement;
}

function clearPendingChatRequest(request) {
    if (
        !request ||
        pendingChatRequests.get(request.chatId) !== request
    ) {
        return false;
    }

    pendingChatRequests.delete(request.chatId);

    if (pendingChatRequest === request) {
        pendingChatRequest = null;
    }

    return true;
}


function findPendingRequestUserHistoryIndex(request, validHistory) {
    const expectedHistory = Array.isArray(request?.history)
        ? request.history
        : [];

    if (
        expectedHistory.length === 0 ||
        !Array.isArray(validHistory) ||
        validHistory.length < expectedHistory.length
    ) {
        return -1;
    }

    const maxStart = validHistory.length - expectedHistory.length;

    for (let start = maxStart; start >= 0; start--) {
        let matches = true;

        for (let offset = 0; offset < expectedHistory.length; offset++) {
            const actual = validHistory[start + offset];
            const expected = expectedHistory[offset];

            if (
                !actual ||
                !expected ||
                actual.role !== expected.role ||
                actual.text !== expected.text
            ) {
                matches = false;
                break;
            }
        }

        if (matches) {
            return start + expectedHistory.length - 1;
        }
    }

    return -1;
}


function restorePendingChatRequestUI(chatId, validHistory) {
    const request = pendingChatRequests.get(chatId);

    if (
        !request ||
        request.chatId !== chatId ||
        chatId !== sessionId ||
        !messages
    ) {
        return;
    }

    request.errorMessageElement = null;

    const messageElements = Array.from(messages.children).filter(element =>
        element?.classList?.contains("message")
    );

    const userIndex = findPendingRequestUserHistoryIndex(
        request,
        validHistory
    );

    const persistedUserMessage =
        userIndex >= 0
            ? messageElements[userIndex]
            : null;

    request.userMessagePersisted = Boolean(persistedUserMessage);
    request.persistedReplyVisible = false;
    request.persistedReplyText = "";

    if (persistedUserMessage) {
        request.userMessageElement = persistedUserMessage;

        const followingMessage = validHistory[userIndex + 1];

        if (followingMessage?.role === "assistant") {
            request.persistedReplyVisible = true;
            request.persistedReplyText = followingMessage.text;
        }
    } else {
        request.userMessageElement = addMessage(
            request.text,
            "user",
            [],
            chatId
        );

        renderPendingMessageAttachments(
            request.userMessageElement,
            request.attachmentItems
        );
    }

    const errorText =
        typeof request.errorMessageText === "string" &&
        request.errorMessageText.trim()
            ? request.errorMessageText
            : getZenixChatUploadErrorMessage(
                "generic",
                zenixChatUploadPlanCache,
                request.files || []
            );

    request.errorMessageText = errorText;

    const errorElement = addMessage(
        errorText,
        "bot",
        [],
        chatId
    );

    addChatRequestRetryButton(errorElement, request);
}

async function sendMessage(source = "text", retryRequest = null) {
    if (!input || !messages || busy) return;

    const isRetry = retryRequest !== null;
    const requestSource = source === "voice" ? "voice" : "text";

    if (isRetry) {
        if (
            pendingChatRequest !== retryRequest ||
            retryRequest.chatId !== sessionId ||
            !SESSION_ID_PATTERN.test(retryRequest.chatId) ||
            !SESSION_ID_PATTERN.test(retryRequest.requestId)
        ) {
            return;
        }
    } else if (pendingChatRequest) {
        return;
    }

    let request = retryRequest;

    if (!isRetry) {
        const originalText = input.value.trim();

        const attachmentItems = zenixSelectedChatFiles.filter(item =>
            item?.file instanceof File
        );

        const selectedFiles = attachmentItems.map(item => item.file);

        if (!originalText && selectedFiles.length === 0) return;

        let text = originalText;

        const transliterator = window.ZENIX_ARMENIAN_TRANSLITERATOR;

        if (
            requestSource !== "voice" &&
            armenianTransliterationEnabled &&
            window.ZENIX_LANGUAGE?.getCurrentLanguage?.() === "hy" &&
            typeof transliterator?.convert === "function"
        ) {
            text = transliterator.convert(originalText).trim();
        }

        if (!originalText && selectedFiles.length > 0) {
            const fileOnlyLanguage = String(
                window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
            ).slice(0, 2).toLowerCase();

            const fileOnlyPrompts = {
                hy: "ФЅХ¶Х¤ЦЂХёЦ‚Хґ ХҐХґ ХёЦ‚ХЅХёЦ‚ХґХ¶ХЎХЅХ«ЦЂХҐХ¬ ХЇЦЃХѕХЎХ® Ц†ХЎХµХ¬ХҐЦЂХЁЦ‰",
                en: "Please analyze the attached files.",
                ru: "РџРѕР¶Р°Р»СѓР№СЃС‚Р°, РїСЂРѕР°РЅР°Р»РёР·РёСЂСѓР№ РїСЂРёРєСЂРµРїР»С‘РЅРЅС‹Рµ С„Р°Р№Р»С‹."
            };

            text = fileOnlyPrompts[fileOnlyLanguage] || fileOnlyPrompts.hy;
        }

        if (!text) return;

        request = {
            requestId: makeSessionId(),
            chatId: sessionId,
            originalInputText: originalText,
            text,
            history: [
                ...history,
                {
                    role: "user",
                    text
                }
            ].slice(-20),
            files: selectedFiles.slice(),
            attachmentItems: attachmentItems.slice(),
            source: requestSource,
            userMessageElement: null,
            errorMessageElement: null,
            errorMessageText: null,
            userMessagePersisted: false,
            persistedReplyVisible: false,
            persistedReplyText: ""
        };
    }

    let token;

    try {
        token = getAuthToken();
    } catch (error) {
        if (isRetry && request.errorMessageElement?.isConnected) {
            const button = request.errorMessageElement.querySelector("button");
            if (button) button.disabled = false;
        }

        logoutUser();
        return;
    }

    if (!isRetry) {
        pendingChatRequests.set(request.chatId, request);
        pendingChatRequest = request;
    }

    const selectedFiles = request.files;
    const pendingAttachmentItems = request.attachmentItems;

    let detachedAttachmentItems = [];
    let attachmentsDetachedFromComposer = false;
    let attachmentsCommitted = false;
    let loading = null;

    busy = true;
    updateImageGenerationUI();

    if (sendBtn) {
        sendBtn.disabled = true;
    }

    try {
        if (isRetry && request.errorMessageElement?.isConnected) {
            request.errorMessageElement.remove();
        }

        request.errorMessageElement = null;

        if (!isRetry) {
            try {
                if (checkGreeting(request.text)) {
                    waveRobot();
                }
            } catch (error) {
                console.warn("ZENIX GREETING ERROR:", error);
            }
        }

        if (
            !request.userMessageElement ||
            !request.userMessageElement.isConnected
        ) {
            request.userMessageElement = addMessage(
                request.text,
                "user",
                [],
                request.chatId
            );
        }

        if (!request.userMessageElement) {
            throw new Error("CHAT_USER_MESSAGE_ELEMENT_UNAVAILABLE");
        }

        renderPendingMessageAttachments(
            request.userMessageElement,
            pendingAttachmentItems
        );

        if (selectedFiles.length > 0) {
            const sentFiles = new Set(selectedFiles);

            detachedAttachmentItems = zenixSelectedChatFiles.filter(item =>
                sentFiles.has(item?.file)
            );

            if (detachedAttachmentItems.length > 0) {
                zenixSelectedChatFiles = zenixSelectedChatFiles.filter(
                    item => !sentFiles.has(item?.file)
                );

                attachmentsDetachedFromComposer = true;
                renderChatAttachmentPreview();
            }
        }

        if (
            request.originalInputText &&
            input.value.trim() === request.originalInputText
        ) {
            input.value = "";
            resizeChatInput();
        }

        loading = showLoading();

        const requestOptions = {
            method: "POST",
            headers: {
                "Authorization": "Bearer " + token,
                "X-Request-ID": request.requestId
            }
        };

        if (selectedFiles.length > 0) {
            const formData = new FormData();

            formData.append("sessionId", request.chatId);
            formData.append("history", JSON.stringify(request.history));

            selectedFiles.forEach(file => {
                formData.append("files", file, file.name);
            });

            requestOptions.body = formData;
        } else {
            requestOptions.headers["Content-Type"] = "application/json";

            requestOptions.body = JSON.stringify({
                sessionId: request.chatId,
                history: request.history
            });
        }

        const response = await fetch(
            API_URL + "/api/chat",
            requestOptions
        );

        if (response.status === 401) {
            clearPendingChatRequest(request);

            logoutUser();
            return;
        }

        const responseText = await response.text();

        let data = null;

        try {
            data = responseText ? JSON.parse(responseText) : null;
        } catch {
            throw new Error("SERVER_INVALID_JSON");
        }

        if (!response.ok) {
            throw new Error(data?.error || "ZENIX CHAT ERROR");
        }

        if (
            !data ||
            typeof data.reply !== "string" ||
            !data.reply.trim()
        ) {
            throw new Error("INVALID_CHAT_REPLY");
        }

        const responseAttachments = Array.isArray(data.attachments)
            ? data.attachments
            : [];

        if (
            selectedFiles.length > 0 &&
            responseAttachments.length !== selectedFiles.length
        ) {
            throw new Error("ATTACHMENT_METADATA_MISSING");
        }

        const persistedAttachmentsAlreadyRendered =
            request.userMessagePersisted === true &&
            Boolean(
                request.userMessageElement.querySelector(
                    ".zenix-message-attachments"
                )
            );

        if (
            responseAttachments.length > 0 &&
            !persistedAttachmentsAlreadyRendered
        ) {
            renderMessageAttachments(
                request.userMessageElement,
                responseAttachments,
                request.chatId
            );
        }

        if (selectedFiles.length > 0) {
            attachmentsCommitted = true;

            pendingAttachmentItems.forEach(item => {
                if (item?.url) {
                    URL.revokeObjectURL(item.url);
                    item.url = null;
                }
            });

            renderChatAttachmentPreview();
        }

        const historyUserMessage = {
            role: "user",
            text: request.text
        };

        if (responseAttachments.length > 0) {
            historyUserMessage.attachments = responseAttachments;
        }

        if (!request.userMessagePersisted) {
            history.push(historyUserMessage);
        }

        const persistedReplyAlreadyRendered =
            request.persistedReplyVisible === true &&
            request.persistedReplyText === data.reply;

        if (!persistedReplyAlreadyRendered) {
            history.push({
                role: "assistant",
                text: data.reply
            });
        }

        if (history.length > 20) {
            history = history.slice(-20);
        }

        if (!persistedReplyAlreadyRendered) {
            addMessage(data.reply, "bot", [], request.chatId);
        }

        if (request.errorMessageElement?.isConnected) {
            request.errorMessageElement.remove();
        }

        request.errorMessageElement = null;

        clearPendingChatRequest(request);

        if (
            request.source === "voice" &&
            ZENIX_VOICE_OUTPUT_ENABLED
        ) {
            void speakReply(data.reply);
        }

    } catch (error) {
        console.error("ZENIX CHAT ERROR:", error);

        const errorCode = String(
            error?.message || "ZENIX_CHAT_FAILED"
        );

        let uploadPlan = zenixChatUploadPlanCache;

        if (
            [
                "FILE_TOO_LARGE",
                "REQUEST_TOO_LARGE",
                "USAGE_LIMIT_EXCEEDED",
                "ATTACHMENT_DAILY_LIMIT_EXCEEDED",
                "VIDEO_DURATION_LIMIT_EXCEEDED"
            ].includes(errorCode)
        ) {
            try {
                uploadPlan = await getZenixChatUploadPlan(true);
            } catch (planError) {
                console.warn(
                    "ZENIX CHAT ERROR PLAN REFRESH FAILED:",
                    planError?.message || "UNKNOWN"
                );
            }
        }

        request.errorMessageText = getZenixChatUploadErrorMessage(
            errorCode,
            uploadPlan,
            selectedFiles
        );

        const errorMessageElement = addMessage(
            request.errorMessageText,
            "bot",
            [],
            request.chatId
        );

        if (
            pendingChatRequest === request &&
            request.chatId === sessionId
        ) {
            addChatRequestRetryButton(errorMessageElement, request);
        }

    } finally {
        if (
            attachmentsDetachedFromComposer &&
            !attachmentsCommitted &&
            pendingChatRequest === request &&
            request.chatId === sessionId
        ) {
            const currentFiles = new Set(
                zenixSelectedChatFiles.map(item => item?.file)
            );

            const restoreItems = detachedAttachmentItems.filter(item =>
                item?.file instanceof File &&
                !currentFiles.has(item.file)
            );

            if (restoreItems.length > 0) {
                zenixSelectedChatFiles = [
                    ...restoreItems,
                    ...zenixSelectedChatFiles
                ];

                renderChatAttachmentPreview();
            }
        }

        if (
            pendingChatRequest === request &&
            request.chatId === sessionId &&
            request.originalInputText &&
            !input.value.trim()
        ) {
            input.value = request.originalInputText;
            resizeChatInput();
        }

        if (loading) {
            loading.remove();
        }

        busy = false;
        updateImageGenerationUI();

        if (sendBtn) {
            sendBtn.disabled = Boolean(pendingChatRequest);
        }

        if (input) {
            input.focus();
        }

        if (
            pendingChatRequest === request &&
            request.errorMessageElement?.isConnected
        ) {
            const button = request.errorMessageElement.querySelector("button");
            if (button) button.disabled = false;
        }
    }
}

// SEND BUTTON
if (sendBtn) {
    sendBtn.addEventListener("click", sendMessage);
} else {
    console.error("ZENIX: sendBtn not found");
}

// ==========================================
// ZENIX SEND MESSAGE
// ==========================================





// ENTER KEY

if (input) {
    input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            sendMessage();
        }
    });
}


function updateVoiceButton(isRecording) {
    if (!voiceBtn) return;

    const language = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
    ).slice(0, 2).toLowerCase();

    const labels = {
        hy: {
            microphone: "Խոսափող",
            stop: "Դադարեցնել ձայնագրությունը",
            disabled: "Մուտքային ձայնն անջատված է"
        },
        en: {
            microphone: "Microphone",
            stop: "Stop recording",
            disabled: "Voice input is off"
        },
        ru: {
            microphone: "Микрофон",
            stop: "Остановить запись",
            disabled: "Входящий звук выключен"
        }
    };

    const currentLabels = labels[language] || labels.hy;

    const inputEnabled = Boolean(ZENIX_VOICE_INPUT_ENABLED);

    const buttonLabel = !inputEnabled
        ? currentLabels.disabled
        : isRecording
            ? currentLabels.stop
            : currentLabels.microphone;

    voiceBtn.disabled = !inputEnabled;
    voiceBtn.setAttribute("aria-disabled", String(!inputEnabled));
    voiceBtn.setAttribute("aria-label", buttonLabel);

    voiceBtn.setAttribute(
        "aria-pressed",
        String(Boolean(inputEnabled && isRecording))
    );

    voiceBtn.classList.toggle(
        "listening",
        Boolean(inputEnabled && isRecording)
    );
}


// ==========================================
// MICROPHONE
// ==========================================

async function startListening() {
    if (!ZENIX_VOICE_INPUT_ENABLED) return;

    if (starting || listening || mediaRecorder) {
        return;
    }

    if (
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia ||
        typeof MediaRecorder === "undefined"
    ) {
        addMessage("Քո դիտարկիչը չի աջակցում ձայնագրությանը։");
        return;
    }

    starting = true;
    micStartCancelled = false;

    let stream = null;

    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: true
        });

        // Եթե օգտատերը չեղարկել է միացումը։
        if (micStartCancelled) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }

        recordedChunks = [];

        const mimeTypes = [
            "audio/webm;codecs=opus",
            "audio/webm",
            "audio/mp4"
        ];

        let recorderOptions = {};

        if (typeof MediaRecorder.isTypeSupported === "function") {
            const supportedType = mimeTypes.find(type =>
                MediaRecorder.isTypeSupported(type)
            );

            if (supportedType) {
                recorderOptions.mimeType = supportedType;
            }
        }

        const recorder = new MediaRecorder(
            stream,
            recorderOptions
        );

        mediaRecorder = recorder;

        let recordingFailed = false;
        let recordingCancelled = false;

        const cancelThisRecording = () => {
            recordingCancelled = true;
        };

        cancelActiveRecording = cancelThisRecording;

        let recordedBytes = 0;
        let sizeLimitReached = false;

        recorder.ondataavailable = event => {
            const chunk = event.data;

            if (!chunk || chunk.size <= 0 || recordingFailed) {
                return;
            }

            if (recordedBytes + chunk.size > MAX_VOICE_AUDIO_BYTES) {
                recordingFailed = true;

                if (!sizeLimitReached) {
                    sizeLimitReached = true;
                    addMessage(
                        "Ձայնագրությունը չափազանց մեծ է։ Խնդրում եմ ուղարկիր ավելի կարճ ձայնային հաղորդագրություն։"
                    );
                }

                if (recorder.state !== "inactive") {
                    try {
                        recorder.stop();
                    } catch (stopError) {
                        console.warn("ZENIX AUDIO LIMIT STOP ERROR:", stopError);
                    }
                }

                return;
            }

            recordedBytes += chunk.size;
            recordedChunks.push(chunk);
        };

        recorder.onerror = event => {
            recordingFailed = true;

            console.error(
                "MEDIA RECORDER ERROR:",
                event.error || event
            );

            addMessage(
                "Ձայնագրության ընթացքում սխալ առաջացավ։ Խնդրում եմ կրկին փորձիր։"
            );
        };

        recorder.onstop = async () => {
            // Սահմանաչափի/սխալի դեպքում չենք ստեղծում լրացուցիչ մեծ Blob։
            const audioBlob = (recordingFailed || recordingCancelled)
                ? null
                : new Blob(recordedChunks, {
                    type: recorder.mimeType || "audio/webm"
                });

            recordedChunks = [];

            stream.getTracks().forEach(track => track.stop());

            if (mediaRecorder === recorder) {
                mediaRecorder = null;
            }

            if (cancelActiveRecording === cancelThisRecording) {
                cancelActiveRecording = null;
            }

            listening = false;

        updateVoiceButton(false);

            if (
                !recordingFailed &&
                !recordingCancelled &&
                audioBlob &&
                audioBlob.size > 0
            ) {
                await sendAudioForTranscription(
                    audioBlob,
                    audioBlob.type
                );
            }
        };

        // Պարբերական փոքր կտորները թույլ են տալիս վերահսկել հիշողության օգտագործումը։
        recorder.start(1000);

        listening = true;
updateVoiceButton(true);

    } catch (error) {
        console.error("START RECORDING ERROR:", error);

        if (stream) {
            stream.getTracks().forEach(track => track.stop());
        }

        if (mediaRecorder) {
            mediaRecorder = null;
        }

        recordedChunks = [];
        listening = false;

        updateVoiceButton(false);

        if (error.name === "NotAllowedError") {
            addMessage(
                "Խոսափողի օգտագործման թույլտվությունը մերժված է։ Խնդրում եմ թույլատրի՛ր այն։"
            );
        } else if (error.name === "NotFoundError") {
            addMessage(
                "Խոսափող չի հայտնաբերվել։"
            );
        } else if (error.name === "NotReadableError") {
            addMessage(
                "Խոսափողը հասանելի չէ։ Հնարավոր է՝ այն օգտագործվում է մեկ այլ ծրագրի կողմից։"
            );
        } else {
            addMessage(
                "Չհաջողվեց միացնել խոսափողը։ Խնդրում եմ կրկին փորձիր։"
            );
        }

    } finally {
        starting = false;
        micStartCancelled = false;
    }
}


// STOP LISTENING

function stopListening(discardRecording = false) {
    if (discardRecording && cancelActiveRecording) {
        cancelActiveRecording();
    }

    if (starting) {
        micStartCancelled = true;
    }

    listening = false;

    try {
        if (
            mediaRecorder &&
            mediaRecorder.state !== "inactive"
        ) {
            mediaRecorder.stop();
        }
    } catch (error) {
        console.error("STOP RECORDING ERROR:", error);
    }

    if (voiceBtn) {
      updateVoiceButton(false);
    }
}


// ==========================================
// MICROPHONE BUTTON
// ==========================================

if (voiceBtn) {
    voiceBtn.type = "button";

    voiceBtn.addEventListener("click", () => {
        if (listening) {
            stopListening();
        } else {
            startListening();
        }
    });
}

// ==========================================


// TRANSCRIPTION


// ==========================================
// CONVERT RECORDED AUDIO TO WAV
// ==========================================

async function convertRecordedAudioToWav(blob) {
    if (!blob || !blob.size) {
        throw new Error("EMPTY_AUDIO");
    }

    if (blob.size > MAX_VOICE_AUDIO_BYTES) {
        throw new Error("AUDIO_TOO_LARGE");
    }

    const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) {
        throw new Error("AUDIO_CONTEXT_UNAVAILABLE");
    }

    const audioContext = new AudioContextClass();

    let decodedAudio;

    try {
        const audioData = await blob.arrayBuffer();

        decodedAudio = await audioContext.decodeAudioData(
            audioData.slice(0)
        );

    } finally {
        try {
            await audioContext.close();
        } catch (error) {
            console.warn("AUDIO CONTEXT CLOSE ERROR:", error);
        }
    }

    const sampleRate = decodedAudio.sampleRate;
    const frameCount = decodedAudio.length;
    const channelCount = decodedAudio.numberOfChannels;

    const dataSize = frameCount * 2;

    if (44 + dataSize > MAX_VOICE_AUDIO_BYTES) {
        throw new Error("AUDIO_TOO_LARGE");
    }

    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    function writeString(offset, value) {
        for (let i = 0; i < value.length; i++) {
            view.setUint8(offset + i, value.charCodeAt(i));
        }
    }

    // WAV HEADER

    writeString(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");

    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);

    writeString(36, "data");
    view.setUint32(40, dataSize, true);

    // CONVERT TO MONO PCM 16-BIT

    const channels = [];

    for (let channel = 0; channel < channelCount; channel++) {
        channels.push(decodedAudio.getChannelData(channel));
    }

    for (let i = 0; i < frameCount; i++) {
        let sample = 0;

        for (let channel = 0; channel < channelCount; channel++) {
            sample += channels[channel][i];
        }

        sample /= channelCount;
        sample = Math.max(-1, Math.min(1, sample));

        const pcmValue = sample < 0
            ? sample * 0x8000
            : sample * 0x7FFF;

        view.setInt16(44 + i * 2, pcmValue, true);
    }

    return new Blob([buffer], {
        type: "audio/wav"
    });
}


// ==========================================
// TRANSCRIPTION
// ==========================================

function getZenixVoiceTranscriptionMessages() {
    const language = String(
        window.ZENIX_LANGUAGE?.getCurrentLanguage?.() ||
        document.documentElement.lang ||
        "hy"
    ).slice(0, 2).toLowerCase();

    const translations = {
        hy: {
            processing: "ZENIX-ը մշակում է քո ձայնային հաղորդագրությունը... 🎧",
            quotaExceeded: "ZENIX-ի ձայնային ծառայության սահմանաչափը սպառվել է։ Փորձիր ավելի ուշ։ 💙",
            error: "Ձայնի մշակման ժամանակ սխալ առաջացավ։ Փորձիր կրկին։ 💙"
        },

        en: {
            processing: "ZENIX is processing your voice message... 🎧",
            quotaExceeded: "ZENIX's voice service limit has been reached. Please try again later. 💙",
            error: "An error occurred while processing audio. Please try again. 💙"
        },

        ru: {
            processing: "ZENIX обрабатывает твоё голосовое сообщение... 🎧",
            quotaExceeded: "Лимит голосового сервиса ZENIX исчерпан. Попробуй позже. 💙",
            error: "Во время обработки аудио произошла ошибка. Попробуй ещё раз. 💙"
        }
    };

    return translations[language] || translations.hy;
}
async function sendAudioForTranscription(blob, mimeType) {
    if (!ZENIX_VOICE_INPUT_ENABLED) return;
    try {
        if (!blob || !blob.size) {
            throw new Error("EMPTY_AUDIO");
        }

        addMessage(
            getZenixVoiceTranscriptionMessages().processing
        );

        // WEBM / MP4 -> WAV

        const wavBlob = await convertRecordedAudioToWav(blob);

        if (!ZENIX_VOICE_INPUT_ENABLED) return;

        // WAV -> BASE64

        const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = () => {
                if (typeof reader.result !== "string") {
                    reject(new Error("AUDIO_READ_FAILED"));
                    return;
                }

                const separator = reader.result.indexOf(",");

                if (separator === -1) {
                    reject(new Error("INVALID_AUDIO_DATA"));
                    return;
                }

                resolve(reader.result.slice(separator + 1));
            };

            reader.onerror = () => {
                reject(new Error("AUDIO_READ_FAILED"));
            };

            reader.readAsDataURL(wavBlob);
        });

        if (!ZENIX_VOICE_INPUT_ENABLED) return;

        // GET AUTH TOKEN

        const token = getAuthToken();

        // SEND TO SERVER

        const response = await fetch(
            API_URL + "/api/transcribe",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + token
                },
                body: JSON.stringify({
                    audio: base64,
                    mimeType: "audio/wav"
                })
            }
        );

        let data;

        try {
            data = await response.json();
        } catch {
            throw new Error("SERVER_INVALID_JSON");
        }

        if (response.status === 401) {
            logoutUser();
            return;
        }

        if (!ZENIX_VOICE_INPUT_ENABLED) return;

        if (!response.ok || !data?.success) {
            throw new Error(
                data?.error || "TRANSCRIPTION_FAILED"
            );
        }

        if (
            typeof data.text !== "string" ||
            !data.text.trim()
        ) {
            throw new Error("NO_SPEECH_RECOGNIZED");
        }

        if (!input) {
            throw new Error("INPUT_NOT_FOUND");
        }

        // PUT RECOGNIZED TEXT INTO CHAT

        input.value = data.text.trim();

        // SEND THE RECOGNIZED TEXT TO ZENIX

        if (!ZENIX_VOICE_INPUT_ENABLED) return;

        await sendMessage("voice");

    } catch (error) {
        console.error("TRANSCRIPTION ERROR:", error);

        const message = String(error.message || "").toLowerCase();

        if (
            message.includes("quota") ||
            message.includes("429") ||
            message.includes("resource_exhausted")
        ) {
            addMessage(
                getZenixVoiceTranscriptionMessages().quotaExceeded
            );
        } else {
            addMessage(
                getZenixVoiceTranscriptionMessages().error
            );
        }
    }
}





// MICROPHONE BUTTON

// Խոսափողի կրկնվող listener-ը հեռացված է։

// Duplicate voice listener removed; the single listener is registered above.
// ==========================================
// START ZENIX
// ==========================================

console.log("ZENIX CHAT CONNECTED! рџ’™");

waveRobot();


// ==========================================
// ZENIX PAGE NAVIGATION
// ==========================================

(function initZenixNavigation() {
    "use strict";



const pages = {
    home: document.getElementById("homePage"),
    chats: document.getElementById("chatsPage"),
    favorites: document.getElementById("favoritesPage"),
    settings: document.getElementById("settingsPanel"),
    about: document.getElementById("aboutPage"),
    privacy: document.getElementById("privacyPage"),
    contact: document.getElementById("contactPage"),
    help: document.getElementById("helpPage"),
    terms: document.getElementById("termsPage"),
    buy: document.getElementById("buyPage"),
    pricing: document.getElementById("pricingPage")
};




const titleKeys = {
    home: "interface.title",
    chats: "navigation.chats",
    favorites: "navigation.favorites",
    settings: "interface.settings",
    about: "navigation.about",
    buy: "buy.title",
    pricing: "pricing.title",
    privacy: "privacy.title",
    contact: "contact.title",
    help: "help.title",
    terms: "terms.title"
};


const fallbackTitles = {
    home: "Բարի գալուստ ZENIX",
    chats: "Զրույցներ",
    favorites: "Սիրվածներ",
    settings: "Կարգավորումներ",
    about: "Մեր մասին",
    buy: "Առնել",
    pricing: "Գներ",
    privacy: "Գաղտնիության քաղաքականություն",
    contact: "Կապ մեզ հետ",
    help: "Օգնության կենտրոն",
    terms: "Օգտագործման պայմաններ"
};

    const title = document.getElementById("pageTitle");

    const buttons = document.querySelectorAll(
        ".sidebar nav button[data-page], #homePage button[data-page]"
    );

    let currentPage = "home";

    function updatePageTitle() {
        if (!title) return;

        const key = titleKeys[currentPage];

        const translated = window.ZENIX_T
            ? window.ZENIX_T(key, "")
            : "";

        title.textContent =
            translated || fallbackTitles[currentPage];
    }

    // Local-only preview for PRO and ULTRA plans.
    const localPricingPreviewEnabled =
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1";

    if (pages.pricing) {
        pages.pricing.classList.toggle(
            "zenix-pricing-local-preview",
            localPricingPreviewEnabled
        );

        [".zenix-package-pro", ".zenix-package-ultra"].forEach(selector => {
            const card = pages.pricing.querySelector(selector);
            if (card) card.hidden = !localPricingPreviewEnabled;
        });
    }

    let pricingPlanRequestId = 0;

    async function refreshPricingPlanStatus() {
        const requestId = ++pricingPlanRequestId;
        const pricingPage = pages.pricing;

        if (!pricingPage) return;

        const purchaseButtons = Array.from(
            pricingPage.querySelectorAll(".zenix-plan-buy-btn")
        );

        // Never show purchase controls before the server confirms FREE.
        purchaseButtons.forEach(button => {
            button.hidden = true;
            button.disabled = true;
        });

        const planCards = [
            { code: "FREE", selector: ".zenix-package-free" },
            { code: "PRO", selector: ".zenix-package-pro" },
            { code: "ULTRA", selector: ".zenix-package-ultra" }
        ];

        // Remove any previously displayed active status.
        planCards.forEach(({ selector }) => {
            const card = pricingPage.querySelector(selector);
            if (!card) return;

            card.classList.remove("is-current-plan");

            let marker = card.querySelector("[data-plan-current]");

            if (!marker) {
                marker = document.createElement("span");
                marker.className = "zenix-package-current";
                marker.setAttribute("data-plan-current", "");
                marker.setAttribute("data-i18n", "pricing.active");
                marker.setAttribute("aria-live", "polite");

                marker.textContent =
                    typeof window.ZENIX_T === "function"
                        ? window.ZENIX_T("pricing.active", "ACTIVE")
                        : "ACTIVE";

                const heading = card.querySelector("h3");

                if (heading) {
                    heading.insertAdjacentElement("afterend", marker);
                } else {
                    card.insertBefore(marker, card.firstChild);
                }
            }

            marker.hidden = true;
        });

        pricingPage.dataset.currentPlan = "LOADING";

        let token;

        try {
            token = getAuthToken();
        } catch (error) {
            pricingPage.dataset.currentPlan = "UNAVAILABLE";
            console.warn("ZENIX PRICING: authentication token unavailable.");
            return;
        }

        try {
            const response = await fetch(API_URL + "/api/plan", {
                method: "GET",
                headers: {
                    "Authorization": "Bearer " + token,
                    "Accept": "application/json"
                },
                cache: "no-store"
            });

            if (!response.ok) {
                throw new Error("PLAN_API_HTTP_" + response.status);
            }

            const result = await response.json();

            if (result?.success !== true || !result.plan) {
                throw new Error("INVALID_PLAN_API_RESPONSE");
            }

            const planCode = String(
                result.plan.planCode || ""
            ).trim().toUpperCase();

            const matchingPlan = planCards.find(
                item => item.code === planCode
            );

            if (!matchingPlan) {
                throw new Error("UNKNOWN_ACTIVE_PLAN");
            }

            if (requestId !== pricingPlanRequestId) return;

            const activeCard = pricingPage.querySelector(
                matchingPlan.selector
            );

            if (!activeCard) {
                throw new Error("ACTIVE_PLAN_CARD_NOT_FOUND");
            }

            activeCard.classList.add("is-current-plan");

            const activeMarker = activeCard.querySelector(
                "[data-plan-current]"
            );

            if (activeMarker) {
                activeMarker.hidden = false;
            }

            pricingPage.dataset.currentPlan = planCode;

            // Paid accounts cannot create another paid checkout.
            const canPurchase = planCode === "FREE";

            purchaseButtons.forEach(button => {
                button.hidden = !canPurchase;
                button.disabled = !canPurchase;
            });

            console.info("ZENIX ACTIVE PLAN:", planCode);

        } catch (error) {
            if (requestId !== pricingPlanRequestId) return;

            pricingPage.dataset.currentPlan = "UNAVAILABLE";

            console.error(
                "ZENIX PRICING PLAN LOAD ERROR:",
                error.message
            );
        }
    }
    function bindPricingCheckoutButtons() {
        if (!pages.pricing) return;

        const pricingPage = pages.pricing;

        const buttons = Array.from(
            pricingPage.querySelectorAll(".zenix-plan-buy-btn")
        );

        const status = pricingPage.querySelector(
            "#pricingCheckoutStatus"
        );

        function translate(key, fallback) {
            if (typeof window.ZENIX_T !== "function") {
                return fallback;
            }

            const result = window.ZENIX_T(key, "");

            return typeof result === "string" && result.trim()
                ? result
                : fallback;
        }

        buttons.forEach(button => {
            if (button.dataset.checkoutBound === "true") return;

            button.dataset.checkoutBound = "true";
            button.dataset.defaultLabel = button.textContent.trim();

            button.addEventListener("click", async () => {
                const planCode = String(
                    button.dataset.planCode || ""
                ).trim().toUpperCase();

                if (!["PRO", "ULTRA"].includes(planCode)) return;

                // The API status must be known before checkout.
                if (pricingPage.dataset.currentPlan !== "FREE") {
                    if (status) {
                        status.textContent = translate(
                            "pricing.alreadyPaid",
                            "A paid plan is already active."
                        );
                    }

                    void refreshPricingPlanStatus();
                    return;
                }

                buttons.forEach(item => {
                    item.disabled = true;
                });

                button.textContent = translate(
                    "pricing.checkoutLoading",
                    "Opening payment page..."
                );

                if (status) status.textContent = "";

                let redirectStarted = false;

                try {
                    const token = getAuthToken();

                    const response = await fetch(
                        API_URL + "/api/billing/checkout",
                        {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                "Authorization": "Bearer " + token,
                                "Accept": "application/json"
                            },
                            cache: "no-store",
                            body: JSON.stringify({
                                planCode: planCode
                            })
                        }
                    );

                    let result;

                    try {
                        result = await response.json();
                    } catch {
                        throw new Error("INVALID_CHECKOUT_RESPONSE");
                    }

                    if (response.status === 401) {
                        throw new Error("AUTH_REQUIRED");
                    }

                    if (
                        response.status === 409 &&
                        result?.error === "ACTIVE_PAID_PLAN_EXISTS"
                    ) {
                        await refreshPricingPlanStatus();
                        throw new Error("ACTIVE_PAID_PLAN_EXISTS");
                    }

                    if (
                        !response.ok ||
                        result?.success !== true ||
                        result.planCode !== planCode ||
                        typeof result.sessionId !== "string" ||
                        !result.sessionId.trim() ||
                        typeof result.checkoutUrl !== "string"
                    ) {
                        throw new Error(
                            result?.error || "CHECKOUT_FAILED"
                        );
                    }

                    const destination = new URL(result.checkoutUrl);

                    const validDodoHost =
                        destination.hostname === "dodopayments.com" ||
                        destination.hostname.endsWith(".dodopayments.com");

                    if (
                        destination.protocol !== "https:" ||
                        !validDodoHost
                    ) {
                        throw new Error("INVALID_CHECKOUT_URL");
                    }

                    // Navigate only to the authenticated server's
                    // validated HTTPS Dodo checkout URL.
                    redirectStarted = true;
                    window.location.assign(destination.href);

                } catch (error) {
                    console.error(
                        "ZENIX CHECKOUT ERROR:",
                        error.message
                    );

                    let key = "pricing.checkoutFailed";
                    let fallback =
                        "Could not open the payment page. Please try again.";

                    if (error.message === "AUTH_REQUIRED") {
                        key = "pricing.loginRequired";
                        fallback = "Sign in to continue to payment.";
                    } else if (
                        error.message === "ACTIVE_PAID_PLAN_EXISTS"
                    ) {
                        key = "pricing.alreadyPaid";
                        fallback = "A paid plan is already active.";
                    }

                    if (status) {
                        status.textContent = translate(key, fallback);
                    }

                } finally {
                    if (!redirectStarted) {
                        const canPurchase =
                            pricingPage.dataset.currentPlan === "FREE";

                        buttons.forEach(item => {
                            item.hidden = !canPurchase;
                            item.disabled = !canPurchase;

                            item.textContent = translate(
                                item.getAttribute("data-i18n"),
                                item.dataset.defaultLabel || ""
                            );
                        });
                    }
                }
            });
        });
    }

    bindPricingCheckoutButtons();

    function openPage(name) {
        if (!pages[name]) return;

        currentPage = name;

        Object.entries(pages).forEach(([key, page]) => {
            if (!page) return;

            page.hidden = key !== name;
            page.classList.toggle("active", key === name);
        });

        buttons.forEach(button => {
            button.classList.toggle(
                "active",
                button.dataset.page === name
            );
        });

        updatePageTitle();

        if (name === "pricing" && localPricingPreviewEnabled) {
            void refreshPricingPlanStatus();
        }

        try {
            sessionStorage.setItem("zenix_current_page", name);
        } catch (error) {
            console.warn("PAGE STORAGE ERROR:", error);
        }
    }

    buttons.forEach(button => {
        button.addEventListener("click", () => {
            openPage(button.dataset.page);
        });
    });

    document.querySelectorAll(".back-home").forEach(button => {
        button.addEventListener("click", () => {
            openPage("home");
        });
    });

    openPage("home");

    window.ZENIX_NAVIGATION = {
        openPage,
        getCurrentPage: () => currentPage,
        updatePageTitle
    };

    console.log("ZENIX NAVIGATION CONNECTED рџ’™");
})();


// ==========================================
// ZENIX LANGUAGE SYSTEM
// ==========================================

(function initZenixLanguage() {
    "use strict";

    const languageSelect = document.getElementById("languageSelect");

    const LANGUAGE_STORAGE_KEY = "zenix_language";

    if (!languageSelect) {
        console.error("ZENIX LANGUAGE: languageSelect not found");
        return;
    }

    if (
        !window.ZENIX_LANGUAGE ||
        !window.ZENIX_TRANSLATIONS ||
        typeof window.ZENIX_T !== "function"
    ) {
        console.error("ZENIX LANGUAGE SYSTEM NOT LOADED");
        return;
    }

    function getSavedLanguage() {
        try {
            const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);

            return window.ZENIX_LANGUAGE.isSupportedLanguage(saved)
                ? saved
                : "hy";

        } catch (error) {
            console.warn("LANGUAGE STORAGE ERROR:", error);
            return "hy";
        }
    }

    let pricingCurrencyRates = null;

    const PRICING_RATE_REFRESH_INTERVAL = 6 * 60 * 60 * 1000;

    function updatePricingCurrencyDisplay() {
        const language = String(
            window.ZENIX_LANGUAGE?.getCurrentLanguage?.() || "hy"
        ).slice(0, 2).toLowerCase();

        const rates = pricingCurrencyRates || {
            USD: 358.91,
            RUB: 4.3247
        };

        const prices = [
            { key: "pricing.pricePro", amountAmd: 2500 },
            { key: "pricing.priceUltra", amountAmd: 5000 }
        ];

        prices.forEach(item => {
            const element = document.querySelector(
                '.zenix-price-value[data-i18n="' + item.key + '"]'
            );

            if (!element) return;

            let formatted;

            if (language === "en") {
                formatted = new Intl.NumberFormat("en-US", {
                    style: "currency",
                    currency: "USD",
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                }).format(item.amountAmd / rates.USD);

            } else if (language === "ru") {
                formatted = new Intl.NumberFormat("ru-RU", {
                    style: "currency",
                    currency: "RUB",
                    maximumFractionDigits: 0
                }).format(item.amountAmd / rates.RUB);

            } else {
                formatted =
                    new Intl.NumberFormat("hy-AM", {
                        maximumFractionDigits: 0
                    }).format(item.amountAmd) + " ֏";
            }

            element.textContent = formatted;
        });
    }

    async function refreshPricingCurrencyRates() {
        try {
            const response = await fetch(
                API_URL + "/api/currency-rates",
                {
                    method: "GET",
                    headers: { Accept: "application/json" },
                    cache: "no-store",
                    signal: AbortSignal.timeout(12000)
                }
            );

            if (!response.ok) {
                throw new Error("CURRENCY_API_HTTP_" + response.status);
            }

            const result = await response.json();

            const usd = Number(result?.rates?.USD);
            const rub = Number(result?.rates?.RUB);

            if (
                result?.success !== true ||
                result.baseCurrency !== "AMD" ||
                !Number.isFinite(usd) ||
                usd < 100 || usd > 1000 ||
                !Number.isFinite(rub) ||
                rub < 0.5 || rub > 50
            ) {
                throw new Error("INVALID_CURRENCY_API_RESPONSE");
            }

            pricingCurrencyRates = { USD: usd, RUB: rub };

            updatePricingCurrencyDisplay();

            console.info(
                "ZENIX PRICING CURRENCY UPDATED:",
                pricingCurrencyRates
            );

        } catch (error) {
            console.warn(
                "ZENIX PRICING CURRENCY REFRESH FAILED:",
                error.message
            );

            updatePricingCurrencyDisplay();
        }
    }

function applyPageTranslations() {
    const translate = window.ZENIX_T;

    if (typeof translate !== "function") return;

    document.querySelectorAll("[data-i18n]").forEach(element => {
        const key = element.getAttribute("data-i18n");
        const translated = translate(key, "");

        if (!translated) return;

        // Պահպանում ենք ուղարկելու և խոսափողի կոճակների պատկերակները։
        if (
            element.id === "sendBtn" ||
            element.id === "voiceBtn" ||
            element.id === "armenianTranslitBtn"
        ) {
            element.setAttribute("aria-label", translated);
            return;
        }

        if (element.classList.contains("button-label")) {
            const button = element.closest("button");

            if (button) {
                button.setAttribute("aria-label", translated);
            }

            return;
        }

        // Թարմացնում ենք տեսանելի տեքստը։
        element.textContent = translated;
    });

    document.querySelectorAll("[data-i18n-placeholder]").forEach(element => {
        const key = element.getAttribute("data-i18n-placeholder");
        const translated = translate(key, "");

        if (translated) {
            element.placeholder = translated;
        }
    });

    document.querySelectorAll("[data-i18n-title]").forEach(element => {
        const key = element.getAttribute("data-i18n-title");
        const translated = translate(key, "");

        if (translated) {
            element.title = translated;
        }
    });

    updatePricingCurrencyDisplay();
    document.documentElement.lang =
        window.ZENIX_LANGUAGE.getCurrentLanguage();

    const language = window.ZENIX_LANGUAGE.getLanguage();

    document.documentElement.dir =
        language?.direction || "ltr";

    window.ZENIX_NAVIGATION?.updatePageTitle();
}


    function changeLanguage(code) {
        try {
            const language = window.ZENIX_LANGUAGE.setLanguage(code);

            languageSelect.value = code;

            try {
                localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
            } catch (error) {
                console.warn("LANGUAGE SAVE ERROR:", error);
            }

            applyPageTranslations();

            console.log("ZENIX LANGUAGE CHANGED:", language.name);

        } catch (error) {
            console.error("ZENIX LANGUAGE ERROR:", error);

            languageSelect.value =
                window.ZENIX_LANGUAGE.getCurrentLanguage();
        }
    }

    // RESTORE SAVED LANGUAGE

    const savedLanguage = getSavedLanguage();

    changeLanguage(savedLanguage);

    const hasPricingElements = Boolean(
        document.querySelector(
            '.zenix-price-value[data-i18n="pricing.pricePro"], ' +
            '.zenix-price-value[data-i18n="pricing.priceUltra"]'
        )
    );

    if (hasPricingElements) {
        void refreshPricingCurrencyRates();

        window.setInterval(() => {
            void refreshPricingCurrencyRates();
        }, PRICING_RATE_REFRESH_INTERVAL);
    }

    // LANGUAGE SELECTOR

    languageSelect.addEventListener("change", event => {
        changeLanguage(event.target.value);
    });

    // LANGUAGE CHANGE EVENT

    window.addEventListener(
        "zenix:languageChanged",
        applyPageTranslations
    );

    console.log("ZENIX LANGUAGE CONNECTED рџ’™");

})();
// ==========================================
// ZENIX MOBILE PANEL CONTROL
// Ф±ХѕХҐХ¬ХЎЦЃХ¶ХҐХ¬ cods.js-Х« ХЎХґХҐХ¶ХЎХѕХҐЦЂХ»ХёЦ‚Хґ
// ==========================================

(function initZenixMobilePanels() {
    "use strict";

    function initializeMobilePanels() {
        const menuBtn = document.getElementById("mobileMenuBtn");
        const statusBtn = document.getElementById("mobileStatusBtn");
        const overlay = document.getElementById("mobileOverlay");

        const sidebar = document.querySelector(".sidebar");
        const rightbar = document.querySelector(".rightbar");

        // Ձախ մենյուն այլևս կախված չէ աջ վահանակից։
        if (!menuBtn || !sidebar) {
            console.error("ZENIX: Mobile menu elements not found");
            return;
        }

        function closePanels() {
            document.body.classList.remove(
                "zenix-left-open",
                "zenix-right-open"
            );

            menuBtn.setAttribute("aria-expanded", "false");

            statusBtn?.setAttribute("aria-expanded", "false");
            overlay?.setAttribute("aria-hidden", "true");
        }

        function openLeftPanel() {
            closePanels();

            document.body.classList.add("zenix-left-open");

            menuBtn.setAttribute("aria-expanded", "true");
            overlay?.setAttribute("aria-hidden", "false");
        }

        menuBtn.addEventListener("click", function(event) {
            event.preventDefault();

            const isOpen = document.body.classList.contains(
                "zenix-left-open"
            );

            if (isOpen) {
                closePanels();
            } else {
                openLeftPanel();
            }
        });

        // Աջ վահանակը միացվում է անկախ։
        if (statusBtn && rightbar) {
            statusBtn.addEventListener("click", function(event) {
                event.preventDefault();

                const isOpen = document.body.classList.contains(
                    "zenix-right-open"
                );

                if (isOpen) {
                    closePanels();
                } else {
                    closePanels();

                    document.body.classList.add("zenix-right-open");

                    statusBtn.setAttribute("aria-expanded", "true");
                    overlay?.setAttribute("aria-hidden", "false");
                }
            });
        }

        overlay?.addEventListener("click", closePanels);

        sidebar.addEventListener("click", function(event) {
            const pageButton = event.target.closest(
                "nav button[data-page]"
            );

            if (pageButton) {
                closePanels();
            }
        });

        document.addEventListener("keydown", function(event) {
            if (event.key === "Escape") {
                closePanels();
            }
        });

        window.addEventListener("resize", function() {
            if (window.innerWidth > 750) {
                closePanels();
            }
        });

        console.log("ZENIX MOBILE PANELS CONNECTED");
    }

    if (document.readyState === "loading") {
        document.addEventListener(
            "DOMContentLoaded",
            initializeMobilePanels,
            { once: true }
        );
    } else {
        initializeMobilePanels();
    }

})();



/* ==========================================
   ZENIX CHAT MANAGEMENT SYSTEM
========================================== */

(function initZenixChatManager() {
    "use strict";

    if (!newChatBtn || !chatList || !chatEmptyState) {
        console.error("ZENIX CHAT MANAGER: Required elements missing");
        return;
    }

    let userChats = [];
const favoritesListContainer = document.querySelector(
    "#favoritesPage .favorites-list-container"
);

const favoritesEmptyState = favoritesListContainer
    ? favoritesListContainer.querySelector(".favorite-empty-state")
    : null;

const favoritesSearchInput = document.querySelector(
    '#favoritesPage input[type="search"]'
);
    // Զրույցների ցուցակի առանձին կոնտեյներ։
    const chatItemsContainer = document.createElement("div");
    chatItemsContainer.className = "zenix-chat-items";
    chatItemsContainer.style.width = "100%";

    chatList.appendChild(chatItemsContainer);

    async function readApiResponse(response) {
        const responseText = await response.text();

        try {
            return responseText
                ? JSON.parse(responseText)
                : null;
        } catch {
            throw new Error("SERVER_INVALID_JSON");
        }
    }

    function saveSessionId(id) {
        if (
            typeof id !== "string" ||
            !SESSION_ID_PATTERN.test(id)
        ) {
            throw new Error("INVALID_SESSION_ID");
        }

        if (sessionId !== id) {
            const outgoingRequest = pendingChatRequest;

            if (
                outgoingRequest &&
                outgoingRequest.chatId === sessionId &&
                Array.isArray(outgoingRequest.attachmentItems)
            ) {
                const outgoingItems = new Set(
                    outgoingRequest.attachmentItems
                );

                const previousCount = zenixSelectedChatFiles.length;

                zenixSelectedChatFiles = zenixSelectedChatFiles.filter(
                    item => !outgoingItems.has(item)
                );

                if (zenixSelectedChatFiles.length !== previousCount) {
                    renderChatAttachmentPreview();
                }
            }
        }

        sessionId = id;
        pendingChatRequest = pendingChatRequests.get(id) || null;

        pendingImageGeneration = readPendingImageGeneration(id);
        imageGenerationNotice = "";

        updateImageGenerationUI();

        if (sendBtn) {
            sendBtn.disabled = Boolean(pendingChatRequest);
        }

        try {
            localStorage.setItem("zenix_session", id);
        } catch (error) {
            console.warn("SESSION STORAGE ERROR:", error);
        }
    }

    function formatChatDate(value) {
        const timestamp = Date.parse(value);

        if (!Number.isFinite(timestamp)) {
            return "";
        }

        return new Date(timestamp).toLocaleString();
    }

    // ==========================================
    // RENDER USER CHATS
    // ==========================================

   // ==========================================
// ZENIX CHAT ITEM
// ==========================================


function createChatListItem(chat) {
    const item = document.createElement("div");

    item.className = "zenix-chat-item";
    item.dataset.chatId = chat.id;

    item.classList.toggle(
        "active",
        chat.id === sessionId
    );

    const openButton = document.createElement("button");

    openButton.type = "button";
    openButton.className = "zenix-chat-open";
    openButton.dataset.chatAction = "open";
    openButton.setAttribute(
        "aria-label",
        "Բացել զրույցը " + chat.title
    );

    const title = document.createElement("span");

    title.className = "zenix-chat-item-title";
    title.textContent = chat.title;

    const date = document.createElement("small");

    date.className = "zenix-chat-item-date";
    date.textContent = formatChatDate(chat.updatedAt);

    openButton.appendChild(title);
    openButton.appendChild(date);

    const actions = document.createElement("div");
    actions.className = "zenix-chat-actions";

    // FAVORITE BUTTON

    const favoriteButton = document.createElement("button");

    favoriteButton.type = "button";
    favoriteButton.className =
        "zenix-chat-action zenix-chat-favorite";
    favoriteButton.dataset.chatAction = "favorite";

    favoriteButton.textContent =
        chat.favorite === true ? "★" : "☆";

    favoriteButton.title =
        chat.favorite === true
            ? "Հեռացնել սիրվածներից"
            : "Ավելացնել սիրվածների մեջ";

    favoriteButton.setAttribute(
        "aria-label",
        favoriteButton.title
    );

    favoriteButton.classList.toggle(
        "is-favorite",
        chat.favorite === true
    );

    // RENAME BUTTON

    const renameButton = document.createElement("button");

    renameButton.type = "button";
    renameButton.className =
        "zenix-chat-action zenix-chat-rename";
    renameButton.dataset.chatAction = "rename";

    renameButton.textContent = "✎";
    renameButton.title = "Փոխել զրույցի անունը";

    renameButton.setAttribute(
        "aria-label",
        "Փոխել զրույցի անունը"
    );

    // DELETE BUTTON

    const deleteButton = document.createElement("button");

    deleteButton.type = "button";
    deleteButton.className =
        "zenix-chat-action zenix-chat-delete";
    deleteButton.dataset.chatAction = "delete";

    deleteButton.textContent = "🗑️";
    deleteButton.title = "Ջնջել զրույցը";

    deleteButton.setAttribute(
        "aria-label",
        "Ջնջել զրույցը"
    );

    actions.appendChild(favoriteButton);
    actions.appendChild(renameButton);
    actions.appendChild(deleteButton);

    item.appendChild(openButton);
    item.appendChild(actions);

    return item;
}

// ==========================================
// RENDER USER CHATS
// ==========================================

function renderUserChats() {
    chatItemsContainer.replaceChildren();

    const searchText = chatSearchInput
        ? chatSearchInput.value.trim().toLocaleLowerCase()
        : "";

    const filteredChats = userChats.filter(chat =>
        chat.title.toLocaleLowerCase().includes(searchText)
    );

    if (userChats.length === 0) {
        chatEmptyState.hidden = false;
        chatItemsContainer.hidden = true;
        return;
    }

    chatEmptyState.hidden = true;
    chatItemsContainer.hidden = false;

    if (filteredChats.length === 0) {
        const emptySearch = document.createElement("p");

        emptySearch.className = "zenix-chat-no-results";
        emptySearch.textContent = "Համապատասխան զրույց չի գտնվել։";

        chatItemsContainer.appendChild(emptySearch);
        return;
    }

    const fragment = document.createDocumentFragment();

    filteredChats.forEach(chat => {
        fragment.appendChild(createChatListItem(chat));
    });

    chatItemsContainer.appendChild(fragment);
}


// ==========================================
// RENDER FAVORITE CHATS
// ==========================================

function renderFavorites() {
    if (!favoritesListContainer) return;

    favoritesListContainer.replaceChildren();

    const favorites = userChats.filter(
        chat => chat.favorite === true
    );

    if (favorites.length === 0) {
        favoritesListContainer.classList.remove(
            "zenix-favorites-has-items"
        );

        if (favoritesEmptyState) {
            favoritesListContainer.appendChild(
                favoritesEmptyState
            );
        }

        return;
    }

    favoritesListContainer.classList.add(
        "zenix-favorites-has-items"
    );

    const searchText = favoritesSearchInput
        ? favoritesSearchInput.value.trim().toLocaleLowerCase()
        : "";

    const filteredFavorites = favorites.filter(chat =>
        chat.title.toLocaleLowerCase().includes(searchText)
    );

    if (filteredFavorites.length === 0) {
        const emptySearch = document.createElement("p");

        emptySearch.className = "zenix-chat-no-results";
        emptySearch.textContent = "Սիրվածներում համապատասխան զրույց չի գտնվել։";

        favoritesListContainer.appendChild(emptySearch);
        return;
    }

    const favoriteItems = document.createElement("div");

    favoriteItems.className = "zenix-favorite-items";

    const fragment = document.createDocumentFragment();

    filteredFavorites.forEach(chat => {
        fragment.appendChild(createChatListItem(chat));
    });

    favoriteItems.appendChild(fragment);
    favoritesListContainer.appendChild(favoriteItems);
}


// ==========================================
// UPDATE CHAT FAVORITE
// ==========================================

async function updateChatFavorite(chatId, favorite, button) {
    if (button) button.disabled = true;

    try {
        const token = getAuthToken();

        const response = await fetch(
            API_URL + "/api/chats/" +
            encodeURIComponent(chatId) +
            "/favorite",
            {
                method: "PATCH",
                headers: {
                    "Authorization": "Bearer " + token,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ favorite })
            }
        );

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const data = await readApiResponse(response);

        if (!response.ok || !data?.success) {
            throw new Error(
                data?.error || "FAVORITE_UPDATE_FAILED"
            );
        }

        await loadUserChats();

    } catch (error) {
        console.error(
            "ZENIX UPDATE FAVORITE ERROR:",
            error
        );

        window.alert("Չհաջողվեց փոխել սիրվածների կարգավիճակը։");

    } finally {
        if (button) button.disabled = false;
    }
}
// ==========================================
// ZENIX — RENAME USER CHAT
// ==========================================

async function renameUserChat(chatId, button) {
    if (busy) return;

    const chat = userChats.find(
        item => item.id === chatId
    );

    if (!chat) {
        window.alert("Զրույցը չի գտնվել։");
        return;
    }

    const enteredTitle = window.prompt(
        "Մուտքագրիր զրույցի նոր անունը։",
        chat.title
    );

    if (enteredTitle === null) return;

    const title = enteredTitle
        .trim()
        .replace(/\s+/g, " ");

    if (!title) {
        window.alert("Զրույցի անունը չի կարող դատարկ լինել։");
        return;
    }

    if (title.length > 100) {
        window.alert("Զրույցի անունը կարող է պարունակել առավելագույնը 100 նիշ։");
        return;
    }

    if (title === chat.title) return;

    if (button) button.disabled = true;

    try {
        const token = getAuthToken();

        const response = await fetch(
            API_URL + "/api/chats/" +
            encodeURIComponent(chatId) +
            "/title",
            {
                method: "PATCH",
                headers: {
                    "Authorization": "Bearer " + token,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    title
                })
            }
        );

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const data = await readApiResponse(response);

        if (!response.ok || !data?.success) {
            throw new Error(
                data?.error || "CHAT_TITLE_UPDATE_FAILED"
            );
        }

        await loadUserChats();

    } catch (error) {
        console.error(
            "ZENIX RENAME CHAT ERROR:",
            error
        );

        window.alert("Չհաջողվեց փոխել զրույցի անունը։");

    } finally {
        if (button) button.disabled = false;
    }
}

// ==========================================
// DELETE USER CHAT
// ==========================================

async function deleteUserChat(chatId, button) {
    if (busy) return;

    const confirmed = window.confirm(
        "Վստա՞հ ես, որ ցանկանում ես ջնջել այս զրույցը։"
    );

    if (!confirmed) return;

    if (button) button.disabled = true;

    try {
        const token = getAuthToken();

        const wasActiveChat = sessionId === chatId;

        const response = await fetch(
            API_URL + "/api/chats/" + encodeURIComponent(chatId),
            {
                method: "DELETE",
                headers: {
                    "Authorization": "Bearer " + token
                }
            }
        );

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const data = await readApiResponse(response);

        if (!response.ok || !data?.success) {
            throw new Error(
                data?.error || "CHAT_DELETE_FAILED"
            );
        }

        const deletedPendingRequest = pendingChatRequests.get(chatId);

        if (deletedPendingRequest) {
            pendingChatRequests.delete(chatId);

            if (pendingChatRequest === deletedPendingRequest) {
                pendingChatRequest = null;
            }

            const deletedItems = new Set(
                Array.isArray(deletedPendingRequest.attachmentItems)
                    ? deletedPendingRequest.attachmentItems
                    : []
            );

            const previousCount = zenixSelectedChatFiles.length;

            zenixSelectedChatFiles = zenixSelectedChatFiles.filter(
                item => !deletedItems.has(item)
            );

            deletedItems.forEach(item => {
                if (item?.url) {
                    try {
                        URL.revokeObjectURL(item.url);
                    } catch (error) {
                        console.warn("ZENIX PENDING URL CLEANUP:", error);
                    }

                    item.url = null;
                }
            });

            if (zenixSelectedChatFiles.length !== previousCount) {
                renderChatAttachmentPreview();
            }
        }

        // Եթե ջնջվել է բաց զրույցը,
        // ստեղծում ենք նոր ժամանակավոր Session ID։

        if (wasActiveChat) {
            saveSessionId(makeSessionId());

            history = [];

            if (messages) {
                clearChatMessages();
            }

            window.ZENIX_NAVIGATION?.openPage("home");
        }

        await loadUserChats();

    } catch (error) {
        console.error(
            "ZENIX DELETE CHAT ERROR:",
            error
        );

        window.alert("Չհաջողվեց ջնջել զրույցը։");

    } finally {
        if (button) button.disabled = false;
    }
}

    // ==========================================
    // LOAD USER CHATS
    // ==========================================

    async function loadUserChats() {
        let token;

        try {
            token = getAuthToken();
        } catch (error) {
            logoutUser();
            return;
        }

        const response = await fetch(
            API_URL + "/api/chats",
            {
                method: "GET",
                headers: {
                    "Authorization": "Bearer " + token
                }
            }
        );

        if (response.status === 401) {
            logoutUser();
            return;
        }

        const data = await readApiResponse(response);

        if (
            !response.ok ||
            !data?.success ||
            !Array.isArray(data.chats)
        ) {
            throw new Error(
                data?.error || "CHATS_LOAD_FAILED"
            );
        }

        userChats = data.chats.filter(chat =>
            chat &&
            typeof chat === "object" &&
            typeof chat.id === "string" &&
            SESSION_ID_PATTERN.test(chat.id) &&
            typeof chat.title === "string"
        );
        renderUserChats();
        renderFavorites();
    }

    // ==========================================
    // OPEN EXISTING CHAT
    // ==========================================

    async function openUserChat(chatId) {
        if (busy) return;

        try {
            if (
                typeof chatId !== "string" ||
                !SESSION_ID_PATTERN.test(chatId)
            ) {
                throw new Error("INVALID_CHAT_ID");
            }

            const token = getAuthToken();

            const response = await fetch(
                API_URL + "/api/chats/" + encodeURIComponent(chatId),
                {
                    method: "GET",
                    headers: {
                        "Authorization": "Bearer " + token
                    }
                }
            );
if (response.status === 404) {
    return;
}
            if (response.status === 401) {
                logoutUser();
                return;
            }

            const data = await readApiResponse(response);

            if (
                !response.ok ||
                !data?.success ||
                !Array.isArray(data.history)
            ) {
                throw new Error(
                    data?.error || "CHAT_LOAD_FAILED"
                );
            }

            saveSessionId(chatId);

            // Ամբողջ պատմությունը պահում ենք ցուցադրման համար,
            // իսկ հարցումների համատեքստում օգտագործում ենք վերջին 20 գրառումը։
            const attachmentUuidPattern =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

            const validHistory = data.history.filter(item => {
                if (
                    !item ||
                    typeof item !== "object" ||
                    Array.isArray(item) ||
                    !["user", "assistant"].includes(item.role) ||
                    typeof item.text !== "string"
                ) {
                    return false;
                }

                const hasText = item.text.trim().length > 0;

                const hasValidAttachments =
                    Array.isArray(item.attachments) &&
                    item.attachments.some(attachment =>
                        attachment &&
                        typeof attachment === "object" &&
                        !Array.isArray(attachment) &&
                        typeof attachment.id === "string" &&
                        attachmentUuidPattern.test(attachment.id) &&
                        typeof attachment.name === "string" &&
                        typeof attachment.mimeType === "string" &&
                        Number.isSafeInteger(attachment.size) &&
                        attachment.size > 0 &&
                        ["image", "document", "video"].includes(attachment.kind)
                    );

                return hasText || hasValidAttachments;
            });

            history = validHistory.slice(-20);

            if (messages) {
                const fragment = document.createDocumentFragment();

                validHistory.forEach(item => {
                    fragment.appendChild(
                        createMessageElement(
    item.text,
    item.role === "user" ? "user" : "bot",
    item.attachments,
    chatId
)
                    );
                });

                clearChatMessages();
                messages.appendChild(fragment);
                messages.scrollTop = messages.scrollHeight;

                restorePendingChatRequestUI(
                    chatId,
                    validHistory
                );
            }

            renderUserChats();

            window.ZENIX_NAVIGATION?.openPage("home");

        } catch (error) {
            console.error("ZENIX OPEN CHAT ERROR:", error);
        }
    }

    // ==========================================
    // CREATE NEW CHAT
    // ==========================================

    async function createNewChat() {
        if (busy) return;

        newChatBtn.disabled = true;

        try {
            const token = getAuthToken();

            const response = await fetch(
                API_URL + "/api/chats",
                {
                    method: "POST",
                    headers: {
                        "Authorization": "Bearer " + token
                    }
                }
            );

            if (response.status === 401) {
                logoutUser();
                return;
            }

            const data = await readApiResponse(response);

            if (
                !response.ok ||
                !data?.success ||
                !data.chat?.id ||
                !SESSION_ID_PATTERN.test(data.chat.id)
            ) {
                throw new Error(
                    data?.error || "CHAT_CREATE_FAILED"
                );
            }

            saveSessionId(data.chat.id);

            history = [];

            if (messages) {
                messages.replaceChildren();
            }

            // Թարմացնում ենք ցանկը։
            // Նոր դատարկ զրույցը կարող է դեռ պահպանված չլինել։
            try {
                await loadUserChats();
            } catch (error) {
                console.warn(
                    "ZENIX CHAT LIST REFRESH ERROR:",
                    error.message
                );
            }

            window.ZENIX_NAVIGATION?.openPage("home");

        } catch (error) {
            console.error("ZENIX NEW CHAT ERROR:", error);

        } finally {
            newChatBtn.disabled = false;
        }
    }

    // ==========================================
    // EVENT CONNECTIONS
    // ==========================================

    // Մեկ listener-ը սպասարկում է ցուցակի բոլոր զրույցների գործողությունները։
    function handleChatItemAction(event) {
        const actionButton = event.target?.closest?.("button[data-chat-action]");
        if (!actionButton) return;

        const item = actionButton.closest(".zenix-chat-item");
        if (!item) return;

        const chatId = item.dataset.chatId;
        if (!chatId || !SESSION_ID_PATTERN.test(chatId)) return;

        switch (actionButton.dataset.chatAction) {
            case "open":
                openUserChat(chatId);
                break;

            case "favorite": {
                const chat = userChats.find(entry => entry.id === chatId);
                if (chat) {
                    updateChatFavorite(
                        chatId,
                        chat.favorite !== true,
                        actionButton
                    );
                }
                break;
            }

            case "rename":
                renameUserChat(chatId, actionButton);
                break;

            case "delete":
                deleteUserChat(chatId, actionButton);
                break;
        }
    }

    chatItemsContainer.addEventListener("click", handleChatItemAction);
    favoritesListContainer?.addEventListener("click", handleChatItemAction);

    newChatBtn.addEventListener("click", createNewChat);
if (favoritesSearchInput) {
    favoritesSearchInput.addEventListener(
        "input",
        renderFavorites
    );
}

document.querySelectorAll(
    '.sidebar nav button[data-page="favorites"]'
).forEach(button => {
    button.addEventListener("click", () => {
        loadUserChats().catch(error => {
            console.error(
                "ZENIX FAVORITES LOAD ERROR:",
                error
            );
        });
    });
});
    if (chatSearchInput) {
        chatSearchInput.addEventListener(
            "input",
            renderUserChats
        );
    }

    document.querySelectorAll(
        '.sidebar nav button[data-page="chats"]'
    ).forEach(button => {
        button.addEventListener("click", () => {
            loadUserChats().catch(error => {
                console.error(
                    "ZENIX CHAT LIST ERROR:",
                    error
                );
            });
        });
    });
// Վերականգնում ենք պահպանված զրույցները։
(async () => {
    try {
        await loadUserChats();

        // Բացում ենք միայն այն զրույցը,
        // որն արդեն պահպանված է սերվերում։
        const activeChat = userChats.find(chat => chat.id === sessionId) || userChats[0];

        if (activeChat) {
            await openUserChat(activeChat.id);
        } else {
            await createNewChat();
        }

    } catch (error) {
        console.error(
            "ZENIX CHAT RESTORE ERROR:",
            error
        );
    }
})();
    console.log("ZENIX CHAT MANAGEMENT CONNECTED");

})();
// ==========================================
// ZENIX APPEARANCE SETTINGS
// DARK MODE + NEON EFFECTS
// ==========================================

(function initZenixAppearanceSettings() {
    "use strict";

    const darkModeToggle =
        document.getElementById("darkModeToggle");

    const neonEffectsToggle =
        document.getElementById("neonEffectsToggle");

    const darkModeStatus =
        document.getElementById("darkModeStatus");

    const neonEffectsStatus =
        document.getElementById("neonEffectsStatus");

    if (
        !darkModeToggle ||
        !neonEffectsToggle ||
        !darkModeStatus ||
        !neonEffectsStatus
    ) {
        console.error(
            "ZENIX APPEARANCE SETTINGS: Elements missing"
        );
        return;
    }

    const STORAGE_KEYS = {
        darkMode: "zenix_dark_mode",
        neonEffects: "zenix_neon_effects"
    };

    function readSetting(key, defaultValue) {
        try {
            const value = localStorage.getItem(key);

            if (value === "true") return true;
            if (value === "false") return false;

            return defaultValue;

        } catch (error) {
            console.warn(
                "ZENIX SETTINGS READ ERROR:",
                error
            );

            return defaultValue;
        }
    }

    function saveSetting(key, value) {
        try {
            localStorage.setItem(
                key,
                value ? "true" : "false"
            );

        } catch (error) {
            console.warn(
                "ZENIX SETTINGS SAVE ERROR:",
                error
            );
        }
    }

    const settings = {
        darkMode: readSetting(
            STORAGE_KEYS.darkMode,
            true
        ),

        neonEffects: readSetting(
            STORAGE_KEYS.neonEffects,
            true
        )
    };

    const translations = {
        hy: {
            active: "Ակտիվ",
            inactive: "Անջատված",
            darkMode: "Մուգ թեմա",
            neon: "Նեոնային էֆեկտներ"
        },

        en: {
            active: "Active",
            inactive: "Off",
            darkMode: "Dark mode",
            neon: "Neon effects"
        },

        ru: {
            active: "Активно",
            inactive: "Выключено",
            darkMode: "Тёмная тема",
            neon: "Неоновые эффекты"
        }
    };

    function getLabels() {
        const language =
            window.ZENIX_LANGUAGE?.getCurrentLanguage?.() ||
            document.documentElement.lang ||
            "hy";

        return translations[language] || translations.hy;
    }

    function updateToggle(
        button,
        status,
        enabled,
        label,
        labels
    ) {
        button.setAttribute(
            "aria-checked",
            String(enabled)
        );

        button.setAttribute(
            "aria-label",
            label
        );

        button.title =
            label + ": " +
            (enabled ? labels.active : labels.inactive);

        button.classList.toggle(
            "is-on",
            enabled
        );

        status.textContent = enabled
            ? labels.active
            : labels.inactive;

        status.classList.toggle(
            "is-inactive",
            !enabled
        );
    }

    function applyAppearanceSettings() {
        const root = document.documentElement;

        // DARK MODE

        root.dataset.theme =
            settings.darkMode ? "dark" : "light";

        // NEON EFFECTS

        root.classList.toggle(
            "zenix-no-neon",
            !settings.neonEffects
        );

        const labels = getLabels();

        updateToggle(
            darkModeToggle,
            darkModeStatus,
            settings.darkMode,
            labels.darkMode,
            labels
        );

        updateToggle(
            neonEffectsToggle,
            neonEffectsStatus,
            settings.neonEffects,
            labels.neon,
            labels
        );
    }

    // DARK MODE EVENT

    darkModeToggle.addEventListener("click", () => {
        settings.darkMode = !settings.darkMode;

        saveSetting(
            STORAGE_KEYS.darkMode,
            settings.darkMode
        );

        applyAppearanceSettings();
    });

    // NEON EFFECTS EVENT

    neonEffectsToggle.addEventListener("click", () => {
        settings.neonEffects = !settings.neonEffects;

        saveSetting(
            STORAGE_KEYS.neonEffects,
            settings.neonEffects
        );

        applyAppearanceSettings();
    });

    // LANGUAGE CHANGE

    const languageSelect =
        document.getElementById("languageSelect");

    if (languageSelect) {
        languageSelect.addEventListener(
            "change",
            applyAppearanceSettings
        );
    }

    // INITIAL SETTINGS

    applyAppearanceSettings();

    console.log(
        "ZENIX APPEARANCE SETTINGS CONNECTED"
    );

})();


// ==========================================
// ZENIX VOICE SETTINGS
// INPUT + OUTPUT
// ==========================================

(function initZenixVoiceSettings() {
    "use strict";

    const inputToggle =
        document.getElementById("voiceInputToggle");

    const outputToggle =
        document.getElementById("voiceOutputToggle");

    const inputStatus =
        document.getElementById("voiceInputStatus");

    const outputStatus =
        document.getElementById("voiceOutputStatus");

    const title =
        document.getElementById("voiceSettingsTitle");

    const description =
        document.getElementById("voiceSettingsDescription");

    const inputTitle =
        document.getElementById("voiceInputTitle");

    const inputDescription =
        document.getElementById("voiceInputDescription");

    const outputTitle =
        document.getElementById("voiceOutputTitle");

    const outputDescription =
        document.getElementById("voiceOutputDescription");

    if (
        !inputToggle ||
        !outputToggle ||
        !inputStatus ||
        !outputStatus ||
        !title ||
        !description ||
        !inputTitle ||
        !inputDescription ||
        !outputTitle ||
        !outputDescription
    ) {
        console.error("ZENIX VOICE SETTINGS: Required elements missing");
        return;
    }

    const STORAGE_KEYS = {
        input: "zenix_voice_input",
        output: "zenix_voice_output"
    };

    function readSetting(key) {
        try {
            const value = localStorage.getItem(key);

            if (value === "true") return true;
            if (value === "false") return false;

            return true;
        } catch (error) {
            console.warn("ZENIX VOICE SETTINGS READ ERROR:", error);
            return true;
        }
    }

    function saveSetting(key, value) {
        try {
            localStorage.setItem(
                key,
                value ? "true" : "false"
            );
        } catch (error) {
            console.warn("ZENIX VOICE SETTINGS SAVE ERROR:", error);
        }
    }

    ZENIX_VOICE_INPUT_ENABLED =
        readSetting(STORAGE_KEYS.input);

    ZENIX_VOICE_OUTPUT_ENABLED =
        readSetting(STORAGE_KEYS.output);

    const translations = {
        hy: {
            title: "Ձայնային կարգավորումներ",
            description: "Կառավարիր ZENIX-ի մուտքային և ելքային ձայնը",
            inputTitle: "Մուտքային ձայն",
            inputDescription: "Կառավարիր խոսափողի օգտագործումը",
            outputTitle: "Ելքային ձայն",
            outputDescription: "Կառավարիր ZENIX-ի պատասխանների հնչեցումը",
            active: "Ակտիվ",
            inactive: "Անջատված"
        },

        en: {
            title: "Voice settings",
            description: "Manage ZENIX input and output audio",
            inputTitle: "Voice input",
            inputDescription: "Control microphone access",
            outputTitle: "Voice output",
            outputDescription: "Control spoken ZENIX replies",
            active: "Active",
            inactive: "Off"
        },

        ru: {
            title: "Голосовые настройки",
            description: "Управляй входящим и исходящим звуком ZENIX",
            inputTitle: "Входящий звук",
            inputDescription: "Управление использованием микрофона",
            outputTitle: "Исходящий звук",
            outputDescription: "Управление озвучиванием ответов ZENIX",
            active: "Включено",
            inactive: "Выключено"
        }
    };

    function getLabels() {
        const language = String(
            window.ZENIX_LANGUAGE?.getCurrentLanguage?.() ||
            document.documentElement.lang ||
            "hy"
        ).slice(0, 2).toLowerCase();

        return translations[language] || translations.hy;
    }

    function updateToggle(button, status, enabled, label, labels) {
        button.setAttribute("aria-checked", String(enabled));
        button.setAttribute("aria-label", label);

        button.title =
            label + ": " +
            (enabled ? labels.active : labels.inactive);

        button.classList.toggle("is-on", enabled);

        status.textContent =
            enabled ? labels.active : labels.inactive;

        status.classList.toggle("is-inactive", !enabled);
    }

    function applyVoiceSettings() {
        const labels = getLabels();

        title.textContent = labels.title;
        description.textContent = labels.description;

        inputTitle.textContent = labels.inputTitle;
        inputDescription.textContent = labels.inputDescription;

        outputTitle.textContent = labels.outputTitle;
        outputDescription.textContent = labels.outputDescription;

        updateToggle(
            inputToggle,
            inputStatus,
            ZENIX_VOICE_INPUT_ENABLED,
            labels.inputTitle,
            labels
        );

        updateToggle(
            outputToggle,
            outputStatus,
            ZENIX_VOICE_OUTPUT_ENABLED,
            labels.outputTitle,
            labels
        );

        if (
            !ZENIX_VOICE_INPUT_ENABLED &&
            (starting || listening || mediaRecorder)
        ) {
            stopListening(true);
        }

        updateVoiceButton(Boolean(listening));

        if (!ZENIX_VOICE_OUTPUT_ENABLED) {
            stopVoiceOutput();
        }
    }

    inputToggle.addEventListener("click", () => {
        ZENIX_VOICE_INPUT_ENABLED =
            !ZENIX_VOICE_INPUT_ENABLED;

        saveSetting(
            STORAGE_KEYS.input,
            ZENIX_VOICE_INPUT_ENABLED
        );

        applyVoiceSettings();
    });

    outputToggle.addEventListener("click", () => {
        ZENIX_VOICE_OUTPUT_ENABLED =
            !ZENIX_VOICE_OUTPUT_ENABLED;

        saveSetting(
            STORAGE_KEYS.output,
            ZENIX_VOICE_OUTPUT_ENABLED
        );

        applyVoiceSettings();
    });

    window.addEventListener(
        "zenix:languageChanged",
        applyVoiceSettings
    );

    applyVoiceSettings();

    console.log("ZENIX VOICE SETTINGS CONNECTED");
})();

// ZENIX TITANIUM SCROLLBAR CONTROLLER
(() => {
    const messages = document.getElementById("messages");
    const chat = messages?.closest(".zenix-home-chat");

    if (!messages || !chat || chat.querySelector(".zenix-chat-scrollbar")) {
        return;
    }

    const track = document.createElement("div");

    track.className = "zenix-chat-scrollbar";
    track.setAttribute("role", "scrollbar");
    track.setAttribute("aria-orientation", "vertical");
    track.setAttribute("aria-controls", "messages");
    track.setAttribute("aria-label", "Chat messages scrollbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", "0");
    track.setAttribute("aria-hidden", "true");
    track.tabIndex = -1;

    const thumb = document.createElement("div");
    thumb.className = "zenix-chat-scrollbar-thumb";

    track.appendChild(thumb);
    chat.appendChild(track);

    const clamp = (value, min, max) =>
        Math.min(max, Math.max(min, value));

    let animationFrame = 0;
    let dragState = null;

    function updateScrollbar() {
        animationFrame = 0;

        const maxScroll = messages.scrollHeight - messages.clientHeight;
        const trackHeight = track.clientHeight;

        const visible = maxScroll > 1 && trackHeight > 0;

        track.classList.toggle("is-visible", visible);
        track.tabIndex = visible ? 0 : -1;
        track.setAttribute("aria-hidden", String(!visible));

        if (!visible) return;

        const thumbHeight = Math.min(
            trackHeight,
            Math.max(
                30,
                trackHeight * messages.clientHeight / messages.scrollHeight
            )
        );

        const availableTravel = Math.max(0, trackHeight - thumbHeight);

        const ratio = clamp(messages.scrollTop / maxScroll, 0, 1);
        const thumbPosition = availableTravel * ratio;

        thumb.style.height = thumbHeight + "px";
        thumb.style.transform =
            `translate3d(0, ${thumbPosition}px, 0)`;

        track.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    }

    function scheduleUpdate() {
        if (animationFrame) return;
        animationFrame = window.requestAnimationFrame(updateScrollbar);
    }

    messages.addEventListener("scroll", scheduleUpdate, { passive: true });

    window.addEventListener("resize", scheduleUpdate, { passive: true });

    messages.addEventListener("load", scheduleUpdate, true);

    // Update when messages are added, replaced or changed.
    const mutationObserver = new MutationObserver(() => {
        syncResizeTargets();
        scheduleUpdate();
    });

    mutationObserver.observe(messages, {
        childList: true,
        subtree: true,
        characterData: true
    });

    // Detect message height changes, including loaded content.
    let resizeObserver = null;
    const observedElements = new Set();

    function syncResizeTargets() {
        if (!resizeObserver) return;

        const current = new Set(Array.from(messages.children));

        for (const element of observedElements) {
            if (!current.has(element)) {
                resizeObserver.unobserve(element);
                observedElements.delete(element);
            }
        }

        for (const element of current) {
            if (!observedElements.has(element)) {
                resizeObserver.observe(element);
                observedElements.add(element);
            }
        }
    }

    if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(scheduleUpdate);
        resizeObserver.observe(messages);
        resizeObserver.observe(track);
        syncResizeTargets();
    }

    // Drag the Titanium thumb.
    thumb.addEventListener("pointerdown", event => {
        if (event.pointerType === "mouse" && event.button !== 0) return;

        const travel = track.clientHeight - thumb.offsetHeight;

        if (travel <= 0) return;

        event.preventDefault();

        dragState = {
            pointerId: event.pointerId,
            startY: event.clientY,
            startScroll: messages.scrollTop
        };

        thumb.classList.add("is-dragging");

        try {
            thumb.setPointerCapture(event.pointerId);
        } catch (_) {
            // Continue with normal scrolling if pointer capture is unavailable.
        }
    });

    thumb.addEventListener("pointermove", event => {
        if (!dragState || event.pointerId !== dragState.pointerId) return;

        const travel = track.clientHeight - thumb.offsetHeight;
        const maxScroll = messages.scrollHeight - messages.clientHeight;

        if (travel <= 0 || maxScroll <= 0) return;

        const deltaY = event.clientY - dragState.startY;

        messages.scrollTop = clamp(
            dragState.startScroll + deltaY * maxScroll / travel,
            0,
            maxScroll
        );

        scheduleUpdate();
    });

    function finishDrag() {
        if (!dragState) return;

        dragState = null;
        thumb.classList.remove("is-dragging");
        scheduleUpdate();
    }

    thumb.addEventListener("pointerup", finishDrag);
    thumb.addEventListener("pointercancel", finishDrag);
    thumb.addEventListener("lostpointercapture", finishDrag);

    // Tapping the track jumps to the corresponding message position.
    track.addEventListener("pointerdown", event => {
        if (thumb.contains(event.target)) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;

        const rect = track.getBoundingClientRect();
        const travel = track.clientHeight - thumb.offsetHeight;
        const maxScroll = messages.scrollHeight - messages.clientHeight;

        if (travel <= 0 || maxScroll <= 0) return;

        event.preventDefault();

        const position = event.clientY - rect.top - thumb.offsetHeight / 2;

        messages.scrollTop =
            clamp(position / travel, 0, 1) * maxScroll;

        scheduleUpdate();
    });

    // Keyboard support.
    track.addEventListener("keydown", event => {
        const page = Math.max(40, messages.clientHeight * 0.85);
        const maxScroll = messages.scrollHeight - messages.clientHeight;

        const actions = {
            ArrowUp: -40,
            ArrowDown: 40,
            PageUp: -page,
            PageDown: page
        };

        if (event.key === "Home") {
            messages.scrollTop = 0;
        } else if (event.key === "End") {
            messages.scrollTop = maxScroll;
        } else if (Object.prototype.hasOwnProperty.call(actions, event.key)) {
            messages.scrollTop += actions[event.key];
        } else {
            return;
        }

        event.preventDefault();
        scheduleUpdate();
    });

    scheduleUpdate();
    window.addEventListener("load", scheduleUpdate, { once: true });
})();


// ==========================================
// ZENIX BACK TO TOP CONTROLLER
// ==========================================
(() => {
    const app = document.querySelector(".app");
    if (!app) return;

    // Main logo returns to the existing Home navigation action.
    const brand = document.querySelector(".sidebar .zenix-brand");

    if (brand && !brand.dataset.zenixHomeBound) {
        brand.dataset.zenixHomeBound = "true";

        brand.addEventListener("click", () => {
            document.querySelector(
                '.sidebar nav button[data-page="home"]'
            )?.click();
        });

        brand.addEventListener("keydown", event => {
            if (event.key !== "Enter" && event.key !== " ") return;

            event.preventDefault();
            brand.click();
        });
    }

    // Create the floating button.
    if (document.getElementById("zenixBackToTop")) return;

    const button = document.createElement("button");

    button.type = "button";
    button.id = "zenixBackToTop";
    button.className = "zenix-back-to-top";
    button.textContent = "↑";
    button.setAttribute("aria-label", "Back to top");
    button.title = "Back to top";
    button.hidden = true;

    document.body.appendChild(button);

    const main = document.querySelector(".main");
    const scrollRoot = document.scrollingElement;

    let animationFrame = 0;

    function updateButton() {
        animationFrame = 0;

        const scrollPosition = Math.max(
            window.scrollY || 0,
            scrollRoot?.scrollTop || 0,
            main?.scrollTop || 0
        );

        button.hidden = scrollPosition < 280;
    }

    function scheduleUpdate() {
        if (animationFrame) return;

        animationFrame = window.requestAnimationFrame(updateButton);
    }

    window.addEventListener("scroll", scheduleUpdate, {
        passive: true
    });

    document.addEventListener("scroll", scheduleUpdate, {
        passive: true,
        capture: true
    });

    main?.addEventListener("scroll", scheduleUpdate, {
        passive: true
    });

    window.addEventListener("resize", scheduleUpdate, {
        passive: true
    });

    button.addEventListener("click", () => {
        const behavior = window.matchMedia(
            "(prefers-reduced-motion: reduce)"
        ).matches ? "auto" : "smooth";

        window.scrollTo({
            top: 0,
            behavior
        });

        main?.scrollTo({
            top: 0,
            behavior
        });
    });

    updateButton();

    console.log("ZENIX BACK TO TOP CONNECTED");
})();

// =====================================================
// ZENIX CLOUDFLARE CREDENTIAL SETTINGS
// Per-user encrypted credentials; never store secrets in browser storage.
// =====================================================
(function initZenixCloudflareCredentialSettings() {
    "use strict";

    const form = document.getElementById("cloudflareCredentialsForm");
    const accountIdInput = document.getElementById("cloudflareAccountId");
    const apiTokenInput = document.getElementById("cloudflareApiToken");
    const saveButton = document.getElementById("cloudflareCredentialsSave");
    const deleteButton = document.getElementById("cloudflareCredentialsDelete");
    const statusElement = document.getElementById("cloudflareCredentialsStatus");

    if (
        !form ||
        !accountIdInput ||
        !apiTokenInput ||
        !saveButton ||
        !deleteButton ||
        !statusElement
    ) {
        return;
    }

    const endpoint = "/api/image-provider-credentials";
    let configured = false;
    let busy = false;
    let currentStatusKey = "cloudflareStatusChecking";
    let currentStatusState = "checking";

    const fallbackText = {
        cloudflareStatusChecking: "Checking credential status…",
        cloudflareStatusConfigured: "Cloudflare is configured for this account.",
        cloudflareStatusMissing: "Cloudflare credentials have not been added.",
        cloudflareStatusSaved: "Cloudflare credentials were encrypted and saved.",
        cloudflareStatusDeleted: "Cloudflare credentials were deleted.",
        cloudflareLoginRequired: "Sign in to ZENIX to manage these settings.",
        cloudflareOnlineRequired: "These settings are available only in the online version.",
        cloudflareInvalid: "The Account ID or API Token is invalid. Check the values.",
        cloudflareSaveFailed: "Could not save Cloudflare credentials.",
        cloudflareDeleteFailed: "Could not delete Cloudflare credentials.",
        cloudflareBothRequired: "Enter both the Account ID and API Token.",
        cloudflareUnexpected: "An unexpected error occurred. Please try again."
    };

    function translate(key) {
        const fallback = fallbackText[key] || key;
        const value = typeof window.ZENIX_T === "function"
            ? window.ZENIX_T("settings." + key, fallback)
            : fallback;

        return typeof value === "string" && value ? value : fallback;
    }

    function renderStatus(key, state) {
        currentStatusKey = key;
        currentStatusState = state;
        statusElement.textContent = translate(key);
        statusElement.dataset.state = state;
    }

    function updateButtons() {
        saveButton.disabled = busy;
        deleteButton.disabled = busy || !configured;
    }

    function setBusy(value) {
        busy = Boolean(value);
        updateButtons();
    }

    function getErrorStatus(error, action) {
        if (error?.message === "AUTH_REQUIRED" || error?.status === 401) {
            return "cloudflareLoginRequired";
        }

        if (error?.message === "IMAGE_PROVIDER_CREDENTIALS_ONLINE_REQUIRED") {
            return "cloudflareOnlineRequired";
        }

        if (
            error?.status === 400 ||
            error?.message === "INVALID_CLOUDFLARE_CREDENTIALS" ||
            String(error?.message || "").includes("CLOUDFLARE_ACCOUNT_ID") ||
            String(error?.message || "").includes("CLOUDFLARE_API_TOKEN")
        ) {
            return "cloudflareInvalid";
        }

        if (action === "save") return "cloudflareSaveFailed";
        if (action === "delete") return "cloudflareDeleteFailed";
        return "cloudflareUnexpected";
    }

    async function requestJson(path, method, body) {
        const token = getAuthToken();
        const headers = {
            "Authorization": "Bearer " + token,
            "Accept": "application/json"
        };

        const options = {
            method,
            headers,
            cache: "no-store"
        };

        if (body !== undefined) {
            headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }

        const response = await fetch(API_URL + path, options);
        let payload = {};

        try {
            payload = await response.json();
        } catch {
            payload = {};
        }

        if (!response.ok || payload.success !== true) {
            const error = new Error(
                typeof payload.error === "string"
                    ? payload.error
                    : "IMAGE_PROVIDER_CREDENTIAL_REQUEST_FAILED"
            );
            error.status = response.status;
            throw error;
        }

        return payload;
    }

    async function refreshStatus() {
        renderStatus("cloudflareStatusChecking", "checking");

        try {
            const result = await requestJson(endpoint, "GET");
            const providerStatus = Array.isArray(result.providers)
                ? result.providers.find(
                    provider => provider?.providerId === "cloudflare_flux"
                )
                : null;
            configured = Boolean(providerStatus?.configured);

            updateButtons();
            renderStatus(
                configured
                    ? "cloudflareStatusConfigured"
                    : "cloudflareStatusMissing",
                configured ? "success" : "neutral"
            );
        } catch (error) {
            configured = false;
            updateButtons();
            renderStatus(getErrorStatus(error, "status"), "error");
        }
    }

    form.addEventListener("submit", async event => {
        event.preventDefault();

        if (!form.reportValidity()) return;

        const accountId = accountIdInput.value.trim();
        const apiToken = apiTokenInput.value;

        if (!accountId || !apiToken) {
            renderStatus("cloudflareBothRequired", "error");
            return;
        }

        setBusy(true);

        try {
            const result = await requestJson(
                endpoint + "/cloudflare_flux",
                "PUT",
                {
                    credentials: {
                        accountId,
                        apiToken
                    }
                }
            );

            configured = Boolean(result.configured);
            apiTokenInput.value = "";

            updateButtons();
            renderStatus("cloudflareStatusSaved", "success");
        } catch (error) {
            renderStatus(getErrorStatus(error, "save"), "error");
        } finally {
            setBusy(false);
        }
    });

    deleteButton.addEventListener("click", async () => {
        if (!configured || busy) return;

        if (!window.confirm(translate("cloudflareDeleteConfirm"))) {
            return;
        }

        setBusy(true);

        try {
            const result = await requestJson(
                endpoint + "/cloudflare_flux",
                "DELETE"
            );

            configured = false;
            accountIdInput.value = "";
            apiTokenInput.value = "";

            updateButtons();
            renderStatus(
                result.deleted
                    ? "cloudflareStatusDeleted"
                    : "cloudflareStatusMissing",
                "success"
            );
        } catch (error) {
            renderStatus(getErrorStatus(error, "delete"), "error");
        } finally {
            setBusy(false);
        }
    });

    document.querySelectorAll(
        '.sidebar nav button[data-page="settings"], #homePage button[data-page="settings"]'
    ).forEach(button => {
        button.addEventListener("click", () => {
            void refreshStatus();
        });
    });

    window.addEventListener("zenix:languageChanged", () => {
        renderStatus(currentStatusKey, currentStatusState);
    });

    const settingsPanel = document.getElementById("settingsPanel");
    if (settingsPanel && !settingsPanel.hidden) {
        void refreshStatus();
    }

    updateButtons();
    console.log("ZENIX CLOUDFLARE CREDENTIAL SETTINGS CONNECTED");
})();