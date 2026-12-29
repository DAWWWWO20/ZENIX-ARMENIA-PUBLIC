"use strict";
const { createImageProviderRegistry } = require("./image-provider-registry");
const { executeImageProviderFallback } = require("./image-provider-runner");
const { createAiHordeImageAdapter } = require("./ai-horde-image-adapter");

const DEFAULT_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const POLLINATIONS_CLASSIC_IMAGE_ENDPOINT = "https://image.pollinations.ai/prompt";
const POLLINATIONS_CLASSIC_INTERVAL_MS = 45000; // documented anonymous Classic limit per source IP
const DEFAULT_TRANSLATION_MODEL = "@cf/meta/m2m100-1.2b";
const DEFAULT_PROMPT_UNDERSTANDING_MODEL = "@cf/zai-org/glm-4.7-flash";
const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4/accounts";
const MAX_PROMPT_LENGTH = 2048;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;
const TRANSLATION_TIMEOUT_MS = 45000;
const PROMPT_UNDERSTANDING_TIMEOUT_MS = 35000;
const DEFAULT_STEPS = 4;

const IMAGE_FORMATS = Object.freeze({
    "image/jpeg": "jpg"
});

const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

const ROMANIZED_ARMENIAN_WORDS = Object.freeze({
    aysinqn: "այսինքն",
    che: "չէ",
    chi: "չի",
    haskanum: "հասկանում",
    uxaki: "ուղղակի",
    klor: "կլոր",
    gunayin: "գունային",
    guni: "գույնի",
    fon: "ֆոն",
    foni: "ֆոնի",
    mej: "մեջ",
    srjana: "շրջան",
    srjan: "շրջան",
    shrjana: "շրջան",
    shrjan: "շրջան",
    stexcel: "ստեղծել",
    stexci: "ստեղծի",
    steghcel: "ստեղծել",
    steghci: "ստեղծի",
    sarqi: "սարքի",
    sarqel: "սարքել",
    nkar: "նկար",
    nkarner: "նկարներ",
    im: "իմ",
    hamar: "համար",
    govazdi: "գովազդի",
    govazd: "գովազդ",
    govazdayin: "գովազդային",
    tur: "տուր",
    sirun: "սիրուն",
    chari: "չարի",
    tvec: "տվեց",
    zenix: "ZENIX",
    shat: "շատ",
    lav: "լավ",
    sev: "սև",
    spitak: "սպիտակ",
    karmir: "կարմիր",
    kapuyt: "կապույտ",
    kanach: "կանաչ",
    dexin: "դեղին",
    manushakaguyn: "մանուշակագույն",
    guyn: "գույն",
    guynery: "գույները",
    foni: "ֆոնի",
    vra: "վրա",
    mejtex: "մեջտեղ",
    mi: "մի",
    hat: "հատ",
    miayn: "միայն",
    aranc: "առանց",
    grir: "գրիր",
    stexcir: "ստեղծիր",
    stexc: "ստեղծ",
    tesqov: "տեսքով",
    shatavor: "շատավոր",
    srjan: "շրջան",
    shurj: "շուրջ",
    karox: "կարող",
    karoxa: "կարող է",
    petqa: "պետք է",
    lini: "լինի",
    anum: "անում",
    arel: "արել",
    em: "եմ",
    es: "ես",
    du: "դու",
    inch: "ինչ",
    vor: "որ",
    inchpes: "ինչպես",
    aveli: "ավելի",
    poqr: "փոքր",
    mec: "մեծ",
    mecac: "մեծ",
    fonum: "ֆոնում",
    foni: "ֆոնի",
    // ZENIX_ROMANIZED_WORD_FIX_V2
    eli: "էլի",
    aseci: "ասեցի",
    gunavor: "գունավոր",
    sarqec: "սարքեց",
    sarqech: "սարքեց",
});

const ROMANIZED_DIGRAPHS = Object.freeze([
    ["sh", "շ"], ["ch", "չ"], ["ts", "ց"], ["dz", "ձ"],
    ["zh", "ժ"], ["gh", "ղ"], ["kh", "խ"], ["th", "թ"],
    ["ph", "փ"], ["ev", "և"], ["yu", "յու"], ["ya", "յա"],
    ["vo", "ո"], ["oo", "ու"], ["ou", "ու"]
]);

const ROMANIZED_LETTERS = Object.freeze({
    a: "ա", b: "բ", g: "գ", d: "դ", e: "ե", z: "զ",
    y: "յ", t: "տ", j: "ջ", i: "ի", l: "լ", k: "կ",
    h: "հ", m: "մ", n: "ն", o: "ո", p: "պ", r: "ր",
    s: "ս", v: "վ", u: "ու", f: "ֆ", c: "ծ", q: "ք",
    w: "վ", x: "խ"
});

const ENGLISH_WORDS_IN_MIXED_PROMPTS = new Set([
    "a", "an", "and", "at", "background", "black", "blue", "brown",
    "car", "circle", "city", "color", "colorful", "create", "dark",
    "detailed", "dog", "exactly", "futuristic", "glossy", "green",
    "image", "in", "large", "light", "logo", "make", "modern", "no",
    "of", "on", "one", "orange", "photo", "photorealistic", "pink",
    "purple", "red", "simple", "small", "sunset", "the", "to", "ultra",
    "white", "with", "yellow", "realistic", "cinematic", "bmw", "zenix",
    "advert", "advertising", "advertisement", "beautiful", "premium",
    "promotional", "poster", "brand", "branding", "marketing", "design",
    "digital", "platform", "assistant", "technology", "abstract", "elegant",
    "clean", "glow", "glowing", "neon", "professional", "modern", "phone"
]);

const UPPERCASE_BRAND_TOKENS = new Set([
    "ZENIX", "BMW", "AI", "USB", "HD", "4K", "API", "NASA"
]);

function makeError(code, status) {
    const error = new Error(code);
    error.code = code;
    if (Number.isInteger(status)) error.status = status;
    return error;
}

function validateAbortSignal(signal) {
    if (signal !== undefined && signal !== null && (
        typeof signal.aborted !== "boolean" ||
        typeof signal.addEventListener !== "function"
    )) {
        throw makeError("IMAGE_GENERATION_ABORT_SIGNAL_INVALID", 400);
    }
}

function abortReason(signal) {
    const reason = signal?.reason;
    if (reason instanceof Error && typeof reason.code === "string" &&
        /^[A-Z0-9_]{1,100}$/.test(reason.code)) {
        return reason;
    }
    return makeError("IMAGE_GENERATION_ABORTED", 409);
}

function throwIfAborted(signal) {
    if (signal?.aborted) throw abortReason(signal);
}

function createTimeoutSignal(signal, timeoutMs) {
    validateAbortSignal(signal);
    throwIfAborted(signal);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function validateImageSignature(buffer, mimeType) {
    return (
        Buffer.isBuffer(buffer) &&
        buffer.length >= 12 &&
        mimeType === "image/jpeg" &&
        buffer.subarray(0, 3).equals(JPEG_SIGNATURE)
    );
}

function decodeImageOutput(image) {
    if (!image || typeof image !== "object") {
        throw makeError("IMAGE_GENERATION_OUTPUT_MISSING", 502);
    }

    const mimeType = String(
        image.mime_type || image.mimeType || "image/jpeg"
    ).trim().toLowerCase();

    const extension = IMAGE_FORMATS[mimeType];
    if (!extension) {
        throw makeError("UNSUPPORTED_IMAGE_OUTPUT_MIME", 502);
    }

    const rawBase64 = typeof image.data === "string"
        ? image.data
        : typeof image.image === "string"
            ? image.image
            : "";

    const base64 = rawBase64.replace(/\s/g, "");
    const maximumBase64Length = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4;

    if (
        !base64 ||
        base64.length > maximumBase64Length ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) ||
        base64.length % 4 === 1
    ) {
        throw makeError("INVALID_IMAGE_OUTPUT_BASE64", 502);
    }

    const buffer = Buffer.from(base64, "base64");
    const canonicalBase64 = buffer.toString("base64").replace(/=+$/, "");

    if (
        buffer.length === 0 ||
        buffer.length > MAX_IMAGE_BYTES ||
        canonicalBase64 !== base64.replace(/=+$/, "")
    ) {
        throw makeError("INVALID_IMAGE_OUTPUT_BASE64", 502);
    }

    if (!validateImageSignature(buffer, mimeType)) {
        throw makeError("IMAGE_OUTPUT_SIGNATURE_INVALID", 502);
    }

    return Object.freeze({ buffer, mimeType, extension });
}

// ZENIX_PROVIDER_ERROR_SOURCE_ROUTING_V1
function normalizeProviderError(status, provider = "IMAGE_GENERATION", payload = null) { // ZENIX_PROVIDER_ERROR_DIAGNOSTICS_V3
    const upstreamError = Array.isArray(payload?.errors) && payload.errors.length > 0
        ? payload.errors[0]
        : null;
    const rawProviderCode = upstreamError?.code;
    const parsedProviderCode = rawProviderCode === null || rawProviderCode === undefined || rawProviderCode === ""
        ? NaN
        : Number(rawProviderCode);
    const providerCode = Number.isSafeInteger(parsedProviderCode) ? parsedProviderCode : null;
    const rawProviderMessage = typeof upstreamError?.message === "string"
        ? upstreamError.message
        : "";
    const providerMessage = rawProviderMessage
        ? rawProviderMessage.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)
        : null;
    const dailyAllocationExhausted =
        providerCode === 3036 ||
        /daily free allocation|10,?000 neurons|daily.{0,40}neurons|used up.{0,40}(?:daily|allocation)/i.test(providerMessage || "");

    const providerReason = dailyAllocationExhausted
        ? "DAILY_NEURONS_ALLOCATION_EXHAUSTED"
        : providerCode === 3040
            ? "CAPACITY_TEMPORARILY_UNAVAILABLE"
            : null;
    const normalizedProvider = provider === "PROMPT_TRANSLATION"
        ? "PROMPT_TRANSLATION"
        : provider === "PROMPT_UNDERSTANDING"
            ? "PROMPT_UNDERSTANDING"
            : "IMAGE_GENERATION";

    let errorCode;
    if (status === 429 && dailyAllocationExhausted) {
        errorCode = "IMAGE_WORKERS_AI_DAILY_ALLOCATION_EXHAUSTED";
    } else if (status === 429) {
        errorCode = normalizedProvider === "PROMPT_TRANSLATION"
            ? "IMAGE_PROMPT_TRANSLATION_RATE_LIMITED"
            : normalizedProvider === "PROMPT_UNDERSTANDING"
                ? "IMAGE_PROMPT_UNDERSTANDING_RATE_LIMITED"
                : "IMAGE_GENERATION_RATE_LIMITED";
    } else if (status === 401 || status === 403) {
        errorCode = normalizedProvider === "PROMPT_TRANSLATION"
            ? "IMAGE_PROMPT_TRANSLATION_AUTH_FAILED"
            : normalizedProvider === "PROMPT_UNDERSTANDING"
                ? "IMAGE_PROMPT_UNDERSTANDING_AUTH_FAILED"
                : "IMAGE_GENERATION_PROVIDER_AUTH_FAILED";
    } else if (Number.isInteger(status) && status >= 400 && status <= 599) {
        errorCode = normalizedProvider === "PROMPT_TRANSLATION"
            ? "IMAGE_PROMPT_TRANSLATION_PROVIDER_FAILED"
            : normalizedProvider === "PROMPT_UNDERSTANDING"
                ? "IMAGE_PROMPT_UNDERSTANDING_PROVIDER_FAILED"
                : "IMAGE_GENERATION_PROVIDER_FAILED";
    } else {
        errorCode = normalizedProvider === "PROMPT_TRANSLATION"
            ? "IMAGE_PROMPT_TRANSLATION_PROVIDER_FAILED"
            : normalizedProvider === "PROMPT_UNDERSTANDING"
                ? "IMAGE_PROMPT_UNDERSTANDING_PROVIDER_FAILED"
                : "IMAGE_GENERATION_PROVIDER_FAILED";
        status = 502;
    }

    // Record only bounded provider diagnostics. Never log prompts, credentials, headers, or full bodies.
    const diagnostic = {
        provider: normalizedProvider,
        status,
        errorCode,
        ...(providerCode !== null ? { providerCode } : {}),
        ...(providerReason ? { providerReason } : {}),
        ...(providerMessage ? { providerMessage } : {})
    };
    console.error("ZENIX IMAGE UPSTREAM PROVIDER ERROR:", diagnostic);
    const error = makeError(errorCode, status);
    error.provider = normalizedProvider;
    if (providerCode !== null) error.providerCode = providerCode;
    if (providerReason) error.providerReason = providerReason;
    if (providerMessage) error.providerMessage = providerMessage;
    return error;
}
function hasArmenianScript(text) {
    return /[\u0530-\u058F\uFB13-\uFB17]/u.test(text);
}

function hasCyrillicScript(text) {
    return /[\u0400-\u04FF\u0500-\u052F]/u.test(text);
}

function transliterateRomanizedWord(word) {
    const lower = word.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ROMANIZED_ARMENIAN_WORDS, lower)) {
        return ROMANIZED_ARMENIAN_WORDS[lower];
    }
    if (/^\d+$/.test(word) || UPPERCASE_BRAND_TOKENS.has(word.toUpperCase())) {
        return word;
    }
    if (ENGLISH_WORDS_IN_MIXED_PROMPTS.has(lower)) {
        return word;
    }

    let output = "";
    for (let index = 0; index < lower.length;) {
        let matched = false;
        for (const [latin, armenian] of ROMANIZED_DIGRAPHS) {
            if (latin === "vo" && index > 0) continue; // ZENIX_ROMANIZED_VO_POSITION_FIX_V2
            if (lower.startsWith(latin, index)) {
                output += armenian;
                index += latin.length;
                matched = true;
                break;
            }
        }
        if (matched) continue;

        const character = lower[index];
        if (Object.prototype.hasOwnProperty.call(ROMANIZED_LETTERS, character)) {
            output += ROMANIZED_LETTERS[character];
        } else {
            output += character;
        }
        index++;
    }
    return output;
}

function transliterateRomanizedArmenian(text) {
    if (typeof text !== "string") return "";
    return text.replace(/[A-Za-z][A-Za-z0-9._-]*/g, token =>
        transliterateRomanizedWord(token)
    );
}

function detectPromptLanguage(text) {
    const value = typeof text === "string" ? text : "";
    const hasArmenian = hasArmenianScript(value);
    const hasCyrillic = hasCyrillicScript(value);

    // Do not guess a single source language when both scripts are present.
    // The multilingual interpreter can understand the original mixed request.
    if (hasArmenian && hasCyrillic) return "mixed";
    if (hasArmenian) return "hy";
    if (hasCyrillic) return "ru";

    const tokens = value.match(/[A-Za-z]+/g) || [];
    const normalizedMatches = tokens.filter(token =>
        Object.prototype.hasOwnProperty.call(
            ROMANIZED_ARMENIAN_WORDS,
            token.toLowerCase()
        )
    );

    if (normalizedMatches.length >= 2) return "romanized-hy";
    if (normalizedMatches.some(token => [
        "haskanum", "gunayin", "stexcel", "stexci", "srjana", "shrjana",
        "aysinqn", "manushakaguyn", "kapuyt", "karmir", "anvchar"
    ].includes(token.toLowerCase()))) {
        return "romanized-hy";
    }

    return "en";
}

function isZenixAdvertisingRequest(prompt) {
    if (typeof prompt !== "string" || !/ZENIX/i.test(prompt)) return false;

    const normalized = transliterateRomanizedArmenian(prompt).toLowerCase();
    const advertisingTerms = /(գովազդ|պաստառ|լոգո|բրենդ|advert|promot|marketing|poster|brand|branding|logo|реклам|промо|маркетинг|бренд|логотип|баннер|плакат|афиш)/iu;
    return advertisingTerms.test(prompt) || advertisingTerms.test(normalized);
}

function validateZenixAdvertisingPrompt(originalPrompt, interpretedPrompt) {
    if (!isZenixAdvertisingRequest(originalPrompt)) return;

    // The original request already passed ZENIX-ad detection.
    // Do not require literal ad keywords in the interpreted prompt:
    // valid visual descriptions may describe the brand/platform without saying 'advertising' or 'poster'.
    const hasExactBrand = /\bZENIX\b/i.test(interpretedPrompt);

    if (!hasExactBrand) {
        throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 422);
    }
}

// ZENIX_SCENE_CONSTRAINT_VALIDATOR_V2
const SCENE_NEGATION_PATTERN =
    /\b(?:no|not|never|without|don't|doesn't|do\s+not|must\s+not|cannot|can't)\b|(?<![\p{L}\p{N}])(?:չի|չեն|չեմ|չպետք|առանց|ոչ|մի|не|без|нельзя)(?![\p{L}\p{N}])|\b(?:aranc|voch|chi|chen|chem|mi)\b/iu;

const SCENE_ENTITY_RULES = Object.freeze([
    {
        id: "female_person",
        sourcePattern: /\b(?:woman|girl|lady|female)\b|(?<![\p{L}\p{N}])(?:աղջիկ[\p{L}]*|կին(?:ը|ն|ս|դ)?|կնոջ(?:ը|ից|ում)?|կանայք|կանանց(?:ից|ում)?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:девушк|женщин)[\p{L}]*(?![\p{L}\p{N}])|\b(?:axjik|aghjik)\w*\b|\bkin(?:y|n|s|d)?\b|\bknoj(?:y|ic|um)?\b|\bkanayq\b|\bkananc(?:ic|um)?\b/iu,
        outputPattern: /\b(?:woman|girl|lady|female person)\b/i
    },
    {
        id: "male_person",
        sourcePattern: /\b(?:man|boy|male|gentleman)\b|(?<![\p{L}\p{N}])(?:տղա|տղամարդ)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:мальчик|мужчин)[\p{L}]*(?![\p{L}\p{N}])|\b(?:txa|tgha|tghamard)\w*\b/iu,
        outputPattern: /\b(?:man|boy|male|gentleman|young man|male child)\b/i
    },
    {
        id: "vehicle",
        sourcePattern: /\b(?:car|vehicle|automobile|truck|van)\b|(?<![\p{L}\p{N}])(?:մեքենա|ավտոմեքենա)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:машин|автомобил)[\p{L}]*(?![\p{L}\p{N}])|\b(?:meqen|avtomeqen)\w*\b/iu,
        outputPattern: /\b(?:car|vehicle|automobile|truck|van)\b/i
    },
    {
        id: "hood",
        sourcePattern: /\b(?:hood|bonnet)\b|(?<![\p{L}\p{N}])կապոտ[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])капот[\p{L}]*(?![\p{L}\p{N}])|\bkapot\w*\b/iu,
        outputPattern: /\b(?:hood|bonnet)\b/i
    },
    {
        id: "dog",
        sourcePattern: /\b(?:dog|puppy)\b|(?<![\p{L}\p{N}])շուն[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])собак[\p{L}]*(?![\p{L}\p{N}])|\bshun\w*\b/iu,
        outputPattern: /\b(?:dog|puppy)\b/i
    },
    {
        id: "tree",
        sourcePattern: /\btree\b|(?<![\p{L}\p{N}])ծառ[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])дерев[\p{L}]*(?![\p{L}\p{N}])|\btsar\w*\b/iu,
        outputPattern: /\btree\b/i
    },
    {
        id: "house",
        sourcePattern: /\b(?:house|home|building)\b|(?<![\p{L}\p{N}])(?:տուն|տան)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])дом[\p{L}]*(?![\p{L}\p{N}])|\btun\w*\b/iu,
        outputPattern: /\b(?:house|home|building)\b/i
    },
    {
        id: "cat",
        sourcePattern: /\bcat\b|(?<![\p{L}\p{N}])(?:կատու|կատվ)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:кот|кошк)[\p{L}]*(?![\p{L}\p{N}])|\bkatu\w*\b/iu,
        outputPattern: /\bcat\b/i
    },
    {
        id: "table",
        sourcePattern: /\btable\b|(?<![\p{L}\p{N}])սեղան[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])стол[\p{L}]*(?![\p{L}\p{N}])|\bseghan\w*\b/iu,
        outputPattern: /\btable\b/i
    },
    {
        id: "chair",
        sourcePattern: /\bchair\b|(?<![\p{L}\p{N}])աթոռ[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])стул[\p{L}]*(?![\p{L}\p{N}])|\bator\w*\b/iu,
        outputPattern: /\bchair\b/i
    },
    {
        id: "lake",
        sourcePattern: /\blake\b|(?<![\p{L}\p{N}])լիճ[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])озер[\p{L}]*(?![\p{L}\p{N}])|\blic\w*\b/iu,
        outputPattern: /\blake\b/i
    },
    {
        id: "road",
        sourcePattern: /\b(?:road|street)\b|(?<![\p{L}\p{N}])(?:ճանապարհ|փողոց)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:дорог|улиц)[\p{L}]*(?![\p{L}\p{N}])|\b(?:janaparh|poghots)\w*\b/iu,
        outputPattern: /\b(?:road|street)\b/i
    }
]);

const SCENE_RELATION_RULES = Object.freeze([
    {
        id: "next_to",
        sourcePattern: /\b(?:next\s+to|beside|alongside|adjacent\s+to|near|close\s+to)\b|(?<![\p{L}\p{N}])(?:կողքին|կողքի|рядом\s+с|возле|около)(?![\p{L}\p{N}])|\b(?:koghkin|koxkin|koxqin|koghki|koxqi)\b/iu,
        outputPattern: /\b(?:next\s+to|beside|alongside|adjacent\s+to|near|close\s+to)\b/i
    },
    {
        id: "in_front_of",
        sourcePattern: /\b(?:in\s+front\s+of|ahead\s+of)\b|(?<![\p{L}\p{N}])(?:դիմաց|առջև|առջեւ)[\p{L}]*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])перед(?![\p{L}\p{N}])|\b(?:dimac|arjev|arjevum)\b/iu,
        outputPattern: /\b(?:in\s+front\s+of|ahead\s+of)\b/i
    },
    {
        id: "behind",
        sourcePattern: /\b(?:behind|at\s+the\s+back\s+of)\b|(?<![\p{L}\p{N}])(?:հետևում|հետեւում|ետեւում|позади)(?![\p{L}\p{N}])|\b(?:hetevum|etevum|hetov)\b/iu,
        outputPattern: /\b(?:behind|at\s+the\s+back\s+of|to\s+the\s+rear\s+of)\b/i
    },
    {
        id: "left_of",
        sourcePattern: /\b(?:to\s+the\s+left\s+of|left\s+of)\b|(?<![\p{L}\p{N}])ձախ(?:ից|\s+կողմում)?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])слева\s+от(?![\p{L}\p{N}])|\b(?:dzaxic|dzaqic)\b/iu,
        outputPattern: /\b(?:left\s+of|to\s+the\s+left\s+of|on\s+the\s+left\s+of)\b/i
    },
    {
        id: "right_of",
        sourcePattern: /\b(?:to\s+the\s+right\s+of|right\s+of)\b|(?<![\p{L}\p{N}])աջ(?:ից|\s+կողմում)?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])справа\s+от(?![\p{L}\p{N}])|\bajic\b/iu,
        outputPattern: /\b(?:right\s+of|to\s+the\s+right\s+of|on\s+the\s+right\s+of)\b/i
    },
    {
        id: "between",
        sourcePattern: /\bbetween\b|(?<![\p{L}\p{N}])(?:միջև|միջեւ|между)(?![\p{L}\p{N}])|\bmijev\b/iu,
        outputPattern: /\bbetween\b/i
    },
    {
        id: "under",
        sourcePattern: /\b(?:under|beneath|below)\b|(?<![\p{L}\p{N}])(?:տակ|под)(?![\p{L}\p{N}])|\btak\b/iu,
        outputPattern: /\b(?:under|beneath|below)\b/i
    },
    {
        id: "above",
        sourcePattern: /\b(?:above|over)\b|(?<![\p{L}\p{N}])(?:վերևում|վերեւում|над)(?![\p{L}\p{N}])|\bverevum\b/iu,
        outputPattern: /\b(?:above|over|on\s+top\s+of)\b/i
    },
    {
        id: "inside",
        sourcePattern: /\b(?:inside|within)\b|(?<![\p{L}\p{N}])(?:ներսում|մեջ|внутри)(?![\p{L}\p{N}])|\b(?:mej|nersum)\b/iu,
        outputPattern: /\b(?:inside|within|in\s+(?:the|a|an)\s+(?:car|vehicle|house|home|room|building|box))\b/i
    },
    {
        id: "on_surface",
        sourcePattern: /\b(?:standing|sitting|lying|resting|placed|positioned)\s+on\b|\bon\s+(?:top\s+of\s+)?(?:the\s+)?(?:hood|bonnet|roof|table|chair|ground|road|floor)\b|(?<![\p{L}\p{N}])(?:կապոտ|տանիք|սեղան|աթոռ)[\p{L}]*\s+վրա(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])на\s+(?:капоте|крыше|столе|стуле)(?![\p{L}\p{N}])|\bkapot\w*\s+vra\b/iu,
        outputPattern: /\b(?:standing|sitting|lying|resting|placed|positioned)\s+on\b|\bon\s+(?:top\s+of\s+)?(?:the\s+)?(?:hood|bonnet|roof|table|chair|ground|road|floor)\b/i
    }
]);

const SCENE_FORBIDDEN_POSITION_RULES = Object.freeze([
    ...SCENE_RELATION_RULES.filter(rule => rule.id !== "on_surface"),
    {
        id: "on_hood",
        sourcePattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?(?:hood|bonnet)\b|(?<![\p{L}\p{N}])կապոտ[\p{L}]*\s+վրա(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])на\s+капоте(?![\p{L}\p{N}])|\bkapot\w*\s+vra\b/iu,
        outputPattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?(?:hood|bonnet)\b/i
    },
    {
        id: "on_roof",
        sourcePattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?roof\b|(?<![\p{L}\p{N}])տանիք[\p{L}]*\s+վրա(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])на\s+крыше(?![\p{L}\p{N}])|\btaniq\w*\s+vra\b/iu,
        outputPattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?roof\b/i
    },
    {
        id: "on_table",
        sourcePattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?table\b|(?<![\p{L}\p{N}])սեղան[\p{L}]*\s+վրա(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])на\s+столе(?![\p{L}\p{N}])|\bseghan\w*\s+vra\b/iu,
        outputPattern: /\bon\s+(?:(?:top\s+of)\s+)?(?:(?:the|its|their|his|her|our|your)\s+)?table\b/i
    },
    {
        id: "on_chair",
        sourcePattern: /\bon\s+(?:(?:the|its|their|his|her|our|your)\s+)?chair\b|(?<![\p{L}\p{N}])աթոռ[\p{L}]*\s+վրա(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])на\s+стуле(?![\p{L}\p{N}])|\bator\w*\s+vra\b/iu,
        outputPattern: /\bon\s+(?:(?:the|its|their|his|her|our|your)\s+)?chair\b/i
    }
]);
const SCENE_CLAUSE_SPLIT_PATTERN =
    /[,;.!?\n]|\b(?:but|however|yet|но|однако)\b|(?<![\p{L}\p{N}])(?:բայց|սակայն)(?![\p{L}\p{N}])/iu;

function hasPositiveSceneMatch(source, sourcePattern) {
    const clauses = source.split(SCENE_CLAUSE_SPLIT_PATTERN);

    return clauses.some(clause => {
        const flags = sourcePattern.flags.replace(/[gy]/g, "") + "g";
        const matcher = new RegExp(sourcePattern.source, flags);

        let match;

        while ((match = matcher.exec(clause)) !== null) {
            const before = clause.slice(0, match.index);
            const after = clause.slice(matcher.lastIndex);

            const negatedBefore =
                /(?:^|[^\p{L}\p{N}])(?:no|not|never|without|don't|doesn't|do\s+not|must\s+not|cannot|can't|ոչ\s+թե|չի|չեն|չեմ|չէ|չպետք(?:\s+է)?|առանց|ոչ|не|без|нельзя|нет|aranc|voch|chi|chen|chem|che|չ[\p{L}]+)\s+(?:[\p{L}\p{N}'’-]+\s*){0,3}$/iu.test(before);

            const negatedAfter =
                /^\s*(?:[\p{L}\p{N}'’-]+\s+){0,2}(?:is\s+not|isn't|are\s+not|aren't|չէ|չի|չեն|չեմ|не|нет)(?![\p{L}\p{N}])/iu.test(after);

            if (!negatedBefore && !negatedAfter) {
                return true;
            }

            if (match[0].length === 0) {
                matcher.lastIndex++;
            }
        }

        return false;
    });
}

function hasNegatedSceneMatch(source, sourcePattern) {
    const clauses = source.split(SCENE_CLAUSE_SPLIT_PATTERN);

    for (const clause of clauses) {
        const flags = sourcePattern.flags.replace(/[gy]/g, "") + "g";
        const matcher = new RegExp(sourcePattern.source, flags);
        let match;

        while ((match = matcher.exec(clause)) !== null) {
            const before = clause.slice(0, match.index);
            const after = clause.slice(matcher.lastIndex);

            const negatedBefore =
                /(?:^|[^\p{L}\p{N}])(?:no|not|never|without|don't|doesn't|do\s+not|does\s+not|must\s+not|cannot|can't|ոչ\s+թե|չի|չեն|չեմ|չէ|չպետք(?:\s+է)?|առանց|ոչ|не|без|нельзя|нет|aranc|voch|chi|chen|chem|che|չ[\p{L}]+)\s+(?:[\p{L}\p{N}'’-]+\s*){0,3}$/iu.test(before);

            const negatedAfter =
                /^\s*(?:(?:[\p{L}\p{N}'’-]+)\s+){0,3}(?:is\s+not|isn't|are\s+not|aren't|չէ|չի|չեն|չեմ|не|нет)(?![\p{L}\p{N}])/iu.test(after);

            if (negatedBefore || negatedAfter) return true;

            if (match[0].length === 0) matcher.lastIndex++;
        }
    }

    return false;
}

function validateSpatialSceneConstraints(originalPrompt, interpretedPrompt) {
    const source = typeof originalPrompt === "string" ? originalPrompt : "";
    const output = typeof interpretedPrompt === "string" ? interpretedPrompt : "";

    const requiredEntities = SCENE_ENTITY_RULES
        .filter(rule => hasPositiveSceneMatch(source, rule.sourcePattern));

    const requiredRelations = SCENE_RELATION_RULES
        .filter(rule => hasPositiveSceneMatch(source, rule.sourcePattern));

    const missingEntities = requiredEntities
        .filter(rule => !rule.outputPattern.test(output))
        .map(rule => rule.id);

    const missingRelations = requiredRelations
        .filter(rule => !rule.outputPattern.test(output))
        .map(rule => rule.id);

    const forbiddenPositionsPresent = SCENE_FORBIDDEN_POSITION_RULES
        .filter(rule =>
            hasNegatedSceneMatch(source, rule.sourcePattern) &&
            hasPositiveSceneMatch(output, rule.outputPattern)
        )
        .map(rule => rule.id);

    if (missingEntities.length || missingRelations.length || forbiddenPositionsPresent.length) {
        console.error("ZENIX IMAGE SCENE CONSTRAINT VALIDATION:", {
            errorCode: "IMAGE_PROMPT_SCENE_CONSTRAINTS_NOT_PRESERVED",
            missingEntities,
            missingRelations,
            forbiddenPositionsPresent
        });

        throw makeError("IMAGE_PROMPT_SCENE_CONSTRAINTS_NOT_PRESERVED", 422);
    }
}
// END ZENIX_SCENE_CONSTRAINT_VALIDATOR_V2
function selectPollinationsImageDimensions(prompt) {
    const value = String(prompt || "").toLowerCase();

    if (/(?:\bphone\b|\bsmartphone\b|\bmobile\b|\bwallpaper\b|\bportrait\b|\bvertical\b|lock screen|\bstory\b|9:16)/i.test(value)) {
        return Object.freeze({ width: 432, height: 768 });
    }

    if (/(?:\blandscape\b|\bhorizontal\b|\bbanner\b|\bwide\b|\bdesktop\b|\bmonitor\b|16:9)/i.test(value)) {
        return Object.freeze({ width: 768, height: 432 });
    }

    return Object.freeze({ width: 768, height: 768 });
}

function createPollinationsError(code, status, retryAfterSeconds = null) {
    const error = makeError(code, status);
    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
        error.retryAfterSeconds = Math.min(3600, Math.ceil(retryAfterSeconds));
    }
    return error;
}

function parsePollinationsRetryAfter(value, nowMs = Date.now()) {
    if (typeof value !== "string" || !value.trim()) return null;
    const normalized = value.trim();
    if (/^\d+$/.test(normalized)) {
        const seconds = Number(normalized);
        return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(3600, seconds) : null;
    }
    const retryAt = Date.parse(normalized);
    if (!Number.isFinite(retryAt) || !Number.isFinite(nowMs)) return null;
    const seconds = Math.ceil((retryAt - nowMs) / 1000);
    return seconds > 0 ? Math.min(3600, seconds) : null;
}

function normalizeTranslatedPrompt(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\s+/g, " ").trim();
}

async function readJsonResponse(response, failureCode) {
    try {
        return await response.json();
    } catch {
        throw makeError(failureCode, 502);
    }
}

function createImageProviderRegistryEnvironment(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new Error("INVALID_IMAGE_PROVIDER_REGISTRY_ENVIRONMENT_OPTIONS");
    }
    const source = options.env === undefined ? process.env : options.env;
    if (!source || typeof source !== "object" || Array.isArray(source)) {
        throw new Error("INVALID_IMAGE_PROVIDER_REGISTRY_ENVIRONMENT");
    }

    const environment = {
        ...source,
        CLOUDFLARE_ACCOUNT_ID: options.accountId,
        CLOUDFLARE_API_TOKEN: options.apiToken,
        // Never inherit a shared/server-wide Horde key into a user-scoped service.
        ZENIX_AI_HORDE_API_KEY: typeof options.aiHordeApiKey === "string"
            ? options.aiHordeApiKey.trim()
            : ""
    };

    if (options.userCredentialsOnly === true) {
        const cooldownStore = options.pollinationsCooldownStore;
        const sharedPollinationsAllowed = options.allowSharedPollinationsFallback === true &&
            typeof cooldownStore?.reservePollinationsSlot === "function" &&
            typeof cooldownStore?.extendPollinationsCooldown === "function";
        // Anonymous Pollinations is available only behind the persistent shared source-IP cooldown.
        environment.ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED = sharedPollinationsAllowed ? "true" : "false";
        environment.ZENIX_IMAGE_PROVIDER_AI_HORDE_ENABLED = environment.ZENIX_AI_HORDE_API_KEY ? "true" : "false";
        // This request path remains strictly free-provider-only, regardless of server env approval.
        environment.ZENIX_IMAGE_PAID_PROVIDER_APPROVAL = "";
        environment.ZENIX_IMAGE_PROVIDER_GEMINI_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_FAL_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_REPLICATE_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_OPENAI_ENABLED = "false";
    }


    if (options.cloudflareOnly === true) {
        environment.ZENIX_IMAGE_PROVIDER_CLOUDFLARE_ENABLED = "true";

        environment.ZENIX_AI_HORDE_API_KEY = "";
        environment.ZENIX_IMAGE_PROVIDER_AI_HORDE_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED = "false";

        environment.ZENIX_IMAGE_PAID_PROVIDER_APPROVAL = "";
        environment.ZENIX_IMAGE_PROVIDER_GEMINI_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_FAL_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_REPLICATE_ENABLED = "false";
        environment.ZENIX_IMAGE_PROVIDER_OPENAI_ENABLED = "false";
    }
    return environment;
}

function createImageGenerationService(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new Error("INVALID_IMAGE_SERVICE_OPTIONS");
    }

    const accountId = typeof options.accountId === "string" && options.accountId.trim()
        ? options.accountId.trim()
        : process.env.CLOUDFLARE_ACCOUNT_ID;

    const apiToken = typeof options.apiToken === "string" && options.apiToken.trim()
        ? options.apiToken.trim()
        : process.env.CLOUDFLARE_API_TOKEN;

    const model = options.model || DEFAULT_IMAGE_MODEL;
    const translationModel = options.translationModel || DEFAULT_TRANSLATION_MODEL;
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    const translationTimeoutMs = Number.isInteger(options.translationTimeoutMs) && options.translationTimeoutMs > 0
        ? options.translationTimeoutMs
        : TRANSLATION_TIMEOUT_MS;

    if (
        typeof accountId !== "string" ||
        !/^[a-f0-9]{32}$/i.test(accountId) ||
        typeof apiToken !== "string" ||
        !apiToken.trim() ||
        typeof fetchImpl !== "function"
    ) {
        throw makeError("IMAGE_GENERATION_SERVICE_UNAVAILABLE", 503);
    }

    if (model !== DEFAULT_IMAGE_MODEL || translationModel !== DEFAULT_TRANSLATION_MODEL) {
        throw new Error("IMAGE_GENERATION_MODEL_NOT_ALLOWED");
    }

    const pollinationsCooldownStore = options.pollinationsCooldownStore || null;
    const sharedPollinationsFallbackEnabled = options.userCredentialsOnly === true &&
        options.allowSharedPollinationsFallback === true &&
        typeof pollinationsCooldownStore?.reservePollinationsSlot === "function" &&
        typeof pollinationsCooldownStore?.extendPollinationsCooldown === "function";

    const registryEnvironment = createImageProviderRegistryEnvironment({
        env: options.env || process.env,
        accountId,
        apiToken,
        aiHordeApiKey: options.aiHordeApiKey,
        userCredentialsOnly: options.userCredentialsOnly === true,
        cloudflareOnly: options.cloudflareOnly === true,
        allowSharedPollinationsFallback: sharedPollinationsFallbackEnabled,
        pollinationsCooldownStore
    });
    const providerRegistry = createImageProviderRegistry({ env: registryEnvironment });
    const aiHordeApiKey = typeof options.aiHordeApiKey === "string"
        ? options.aiHordeApiKey.trim()
        : "";
    if (aiHordeApiKey === "0000000000") {
        throw makeError("IMAGE_GENERATION_USER_AI_HORDE_CREDENTIALS_INVALID", 403);
    }
    const aiHordeAdapter = aiHordeApiKey
        ? createAiHordeImageAdapter({ apiKey: aiHordeApiKey, fetchImpl })
        : null;

    const requestHeaders = {
        "Authorization": "Bearer " + apiToken,
        "Content-Type": "application/json",
        "Accept": "application/json"
    };

    const endpointFor = selectedModel =>
        `${CLOUDFLARE_API_BASE}/${accountId}/ai/run/${selectedModel}`;

    // Local-only services use a process guard. Online user-scoped requests require the
    // persistent Neon store so all processes sharing one source IP observe one cooldown.
    let pollinationsNextAllowedAt = 0;
    const nowImpl = typeof options.now === "function" ? options.now : Date.now;

    function pollinationsCooldownError(now = nowImpl()) {
        const waitMs = pollinationsNextAllowedAt - now;
        if (waitMs <= 0) return null;
        return createPollinationsError("POLLINATIONS_CLASSIC_COOLDOWN", 429, Math.ceil(waitMs / 1000));
    }

    async function reservePollinationsSlot(providerSignal) {
        throwIfAborted(providerSignal);
        if (sharedPollinationsFallbackEnabled) {
            const reservation = await pollinationsCooldownStore.reservePollinationsSlot();
            throwIfAborted(providerSignal);
            if (reservation?.reserved !== true) {
                const retryAfter = Number(reservation?.retryAfterSeconds);
                throw createPollinationsError(
                    "POLLINATIONS_CLASSIC_COOLDOWN",
                    429,
                    Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : 45
                );
            }
            return;
        }

        const cooldownError = pollinationsCooldownError();
        if (cooldownError) throw cooldownError;
        pollinationsNextAllowedAt = nowImpl() + POLLINATIONS_CLASSIC_INTERVAL_MS;
    }

    async function extendPollinationsCooldown(retryAfterSeconds) {
        if (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1) return;
        const boundedSeconds = Math.min(3600, retryAfterSeconds);
        if (sharedPollinationsFallbackEnabled) {
            await pollinationsCooldownStore.extendPollinationsCooldown(boundedSeconds);
            return;
        }
        pollinationsNextAllowedAt = Math.max(pollinationsNextAllowedAt, nowImpl() + boundedSeconds * 1000);
    }

    async function translatePromptToEnglish(prompt, sourceMode, signal) {
        throwIfAborted(signal);
        const sourceLanguage = sourceMode === "romanized-hy"
            ? "hy"
            : sourceMode;

        if (sourceLanguage !== "hy" && sourceLanguage !== "ru") {
            throw makeError("IMAGE_PROMPT_TRANSLATION_LANGUAGE_UNSUPPORTED", 422);
        }

        const translationInput = sourceMode === "romanized-hy"
            ? transliterateRomanizedArmenian(prompt)
            : prompt;

        let response;
        try {
            response = await fetchImpl(endpointFor(translationModel), {
                method: "POST",
                headers: requestHeaders,
                body: JSON.stringify({
                    text: translationInput,
                    source_lang: sourceLanguage,
                    target_lang: "en"
                }),
                signal: createTimeoutSignal(signal, translationTimeoutMs)
            });
        } catch (providerError) {
            if (signal?.aborted) throw abortReason(signal);
            if (providerError?.name === "TimeoutError" || providerError?.name === "AbortError") {
                throw makeError("IMAGE_PROMPT_TRANSLATION_TIMEOUT", 408);
            }
            throw makeError("IMAGE_PROMPT_TRANSLATION_FAILED", 502);
        }

        throwIfAborted(signal);
        let payload;
        try {
            payload = await readJsonResponse(response, "IMAGE_PROMPT_TRANSLATION_INVALID_RESPONSE");
        } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            throw error;
        }
        if (!response.ok || payload?.success === false) {
            throw normalizeProviderError(response.status, "PROMPT_TRANSLATION", payload);
        }

        const translated = normalizeTranslatedPrompt(
            payload?.result?.translated_text || payload?.translated_text
        );

        if (!translated || translated.length > MAX_PROMPT_LENGTH || hasArmenianScript(translated)) {
            throw makeError("IMAGE_PROMPT_TRANSLATION_FAILED", 502);
        }

        return translated;
    }

    const promptUnderstandingTimeoutMs = Number.isInteger(options.promptUnderstandingTimeoutMs) && options.promptUnderstandingTimeoutMs > 0
        ? options.promptUnderstandingTimeoutMs
        : PROMPT_UNDERSTANDING_TIMEOUT_MS;

    async function understandImagePrompt(originalPrompt, language, signal) {
        throwIfAborted(signal);
        const romanizedHint = language === "romanized-hy"
            ? transliterateRomanizedArmenian(originalPrompt)
            : "";

        const languageLabels = {
            hy: "Armenian",
            "romanized-hy": "romanized Armenian",
            ru: "Russian",
            en: "English",
            mixed: "mixed Armenian/Russian/English"
        };
        const languageLabel = languageLabels[language] || "mixed-language";

        const userContent = language === "romanized-hy"
            ? "Original user request (romanized Armenian, possibly mixed with English):\n" + originalPrompt +
                "\n\nPhonetic Armenian-script hint (may be imperfect; use only to help understand the original):\n" + romanizedHint
            : "Original user request (" + languageLabel + "):\n" + originalPrompt;

        const systemPromptParts = [
            "You are ZENIX's multilingual image-request interpreter.",
            "Convert the user's request into one concise, complete English prompt for a text-to-image model.",
            "Understand Armenian script, common romanized Armenian, English, Russian Cyrillic, and mixed-language requests.",
            "The original user message is the source of truth in Armenian, English, or Russian. Any phonetic transliteration hint is auxiliary and may contain mistakes.",
            "The user message describes the image to create. Do not answer the user or discuss the request.",
            "Separate the user's intended image from descriptions of a previous incorrect image or a complaint about an earlier result.",
            "When the user says that a previous result contained the wrong subject, text, color, background, or composition, treat those details as rejected content, not as instructions for the new image.",
            "Prioritize the user's corrected desired content over descriptions of a previous result.",
            "Preserve the requested main subject, exact names and written words, quantity, action, attributes, colors, background, setting, layout, spatial relationships, camera view, lighting, style, and every explicit restriction.",
            "Identify the main subject or subjects from the user's emphasis; do not treat incidental background elements as main subjects.",
            "Unless the user explicitly requests a wide, distant, miniature, or small-scale view, prefer close-to-medium framing that makes the main requested subjects prominent.",
            "Make each requested main subject clearly recognizable and visually substantial in the frame; avoid tiny distant subjects and excessive empty background.",
            "When multiple main subjects are requested, keep each clearly visible with balanced composition, natural relative scale, and the requested spatial relationships.",
            "Avoid accidental cropping or occlusion of requested subjects. Explicit user instructions about size, distance, perspective, camera view, or framing always take priority.",
            "Do not replace the requested subject with a different subject.",
            "Do not add unrequested objects, people, animals, buildings, devices, props, scenery, symbols, logos, text, or effects.",
            "Do not invent a background when the user did not request one.",
            "Logo intent has priority over advertising purpose: when the user asks for a ZENIX logo to use in advertising, create a standalone logo asset, not an advertisement poster, banner, wallpaper, background scene, or product mockup. // ZENIX_LOGO_INTENT_PRIORITY_V3",
            "A standalone ZENIX logo must combine an original, distinctive, simple visual symbol with the exact uppercase ZENIX wordmark as one cohesive, professional vector-style identity; do not output only the word ZENIX over a decorative background.",
            "For a standalone logo, use a clean, uncluttered, solid single-color background that does not compete with the logo; no scenery, gradients, decorative poster background, extra text, tagline, or unrelated objects unless explicitly requested.",
            "Only create a poster, banner, or advertising layout when the user explicitly asks for that format. A request for a logo to use in advertising still means a standalone logo, not a poster.",
            "If the user asks for several images but this endpoint creates one image per request, describe one coherent image that best satisfies the request; do not create a collage unless explicitly requested.",
            "For broad aesthetic words such as beautiful, elegant, modern, or premium, improve the visual treatment of the requested subject without adding unrelated content.",
            "Keep exact brand names and quoted text unchanged, including spelling and capitalization.",
            "Translate the meaning faithfully; do not omit negative instructions such as only, without, no, or do not.",
            "Do not append generic instructions about following the description. Do not add a preamble, explanation, heading, quotation marks around the whole result, or markdown.",
            "Return only the final English image prompt as one paragraph."
        ];

        if (isZenixAdvertisingRequest(originalPrompt)) {
            systemPromptParts.push(
                "Brand context: ZENIX is a digital AI assistant platform. When the user requests ZENIX advertising, marketing, or a promotional image, create advertising for this AI platform; never interpret ZENIX as a tree, plant, nature scene, landscape, or unrelated physical product.",
                "For a broad ZENIX advertising request with no explicit standalone-logo request and no specified poster or banner format, create one polished premium digital advertising-poster concept with the exact ZENIX wordmark and tasteful AI/digital visual accents. If the user asks for a logo, follow the standalone-logo rules instead. Do not substitute trees, plants, landscapes, or unrelated objects."
            );
        }

        const systemPrompt = systemPromptParts.join(" "); // ZENIX_IMAGE_PROMPT_QUALITY_FIX_V2

        let response;
        try {
            response = await fetchImpl(endpointFor(DEFAULT_PROMPT_UNDERSTANDING_MODEL), {
                method: "POST",
                headers: requestHeaders,
                body: JSON.stringify({
                    messages: [
                        { role: "system", content: systemPrompt },
                        { role: "user", content: userContent }
                    ],
                    max_completion_tokens: 320,
                    chat_template_kwargs: { enable_thinking: false },
                    temperature: 0.15,
                    stream: false
                }),
                signal: createTimeoutSignal(signal, promptUnderstandingTimeoutMs)
            });
        } catch (providerError) {
            if (signal?.aborted) throw abortReason(signal);
            if (providerError?.name === "TimeoutError" || providerError?.name === "AbortError") {
                throw makeError("IMAGE_PROMPT_UNDERSTANDING_TIMEOUT", 408);
            }
            throw makeError("IMAGE_PROMPT_UNDERSTANDING_UNAVAILABLE", 502);
        }

        throwIfAborted(signal);
        let payload;
        try {
            payload = await readJsonResponse(response, "IMAGE_PROMPT_UNDERSTANDING_INVALID_RESPONSE");
        } catch (error) {
            if (signal?.aborted) throw abortReason(signal);
            throw error;
        }
        if (!response.ok || payload?.success === false) {
            throw normalizeProviderError(response.status, "PROMPT_UNDERSTANDING", payload);
        }

        const result = payload?.result || payload;
        const choiceText = result?.choices?.[0]?.message?.content;
        const rawText = typeof result?.response === "string"
            ? result.response
            : typeof choiceText === "string"
                ? choiceText
                : typeof result?.output_text === "string"
                    ? result.output_text
                    : "";

        let understood = normalizeTranslatedPrompt(rawText);
        understood = understood
            .replace(/^```(?:text|markdown)?\s*/i, "")
            .replace(/\s*```$/i, "")
            .replace(/^image prompt\s*:\s*/i, "")
            .replace(/^english prompt\s*:\s*/i, "")
            .replace(/^prompt\s*:\s*/i, "")
            .trim();

        const selectedChoice = result?.choices?.[0];
        const promptOutputDiagnostic = {
            outputField: typeof result?.response === "string"
                ? "response"
                : typeof choiceText === "string"
                    ? "choices[0].message.content"
                    : typeof result?.output_text === "string"
                        ? "output_text"
                        : "not-found",
            resultKeys: result && typeof result === "object"
                ? Object.keys(result).slice(0, 12)
                : [],
            choicesCount: Array.isArray(result?.choices) ? result.choices.length : 0,
            finishReason: typeof selectedChoice?.finish_reason === "string"
                ? selectedChoice.finish_reason
                : null,
            outputLength: understood.length,
            hasArmenianScript: hasArmenianScript(understood),
            hasExactZenix: /ZENIX/i.test(understood)
        };

        if (!understood) {
            console.error("ZENIX IMAGE PROMPT UNDERSTANDING DIAGNOSTIC:", {
                ...promptOutputDiagnostic,
                rejection: "EMPTY_OR_UNSUPPORTED_TEXT"
            });
            throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 502);
        }
        if (understood.length > MAX_PROMPT_LENGTH) {
            console.error("ZENIX IMAGE PROMPT UNDERSTANDING DIAGNOSTIC:", {
                ...promptOutputDiagnostic,
                rejection: "OUTPUT_TOO_LONG"
            });
            throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 502);
        }
        // ZENIX_ARMENIAN_GLM_OUTPUT_FALLBACK_V5
        if (hasArmenianScript(understood)) {
            console.info("ZENIX IMAGE PROMPT UNDERSTANDING RECOVERY:", {
                ...promptOutputDiagnostic,
                recovery: "M2M100_ARMENIAN_TO_ENGLISH"
            });
            try {
                let recoveryResponse;
                try {
                    recoveryResponse = await fetchImpl(endpointFor(DEFAULT_TRANSLATION_MODEL), {
                        method: "POST",
                        headers: {
                            "Authorization": "Bearer " + apiToken,
                            "Content-Type": "application/json",
                            "Accept": "application/json"
                        },
                        body: JSON.stringify({
                            text: understood,
                            source_lang: "hy",
                            target_lang: "en"
                        }),
                        signal: createTimeoutSignal(signal, 45000)
                    });
                } catch (providerError) {
                    if (signal?.aborted) throw abortReason(signal);
                    if (providerError?.name === "TimeoutError" || providerError?.name === "AbortError") {
                        throw makeError("IMAGE_PROMPT_TRANSLATION_TIMEOUT", 408);
                    }
                    throw makeError("IMAGE_PROMPT_TRANSLATION_FAILED", 502);
                }
                let recoveryPayload;
                try {
                    recoveryPayload = await recoveryResponse.json();
                } catch {
                    if (signal?.aborted) throw abortReason(signal);
                    throw makeError("IMAGE_PROMPT_TRANSLATION_INVALID_RESPONSE", 502);
                }
                throwIfAborted(signal);
                if (!recoveryResponse.ok || recoveryPayload?.success === false) {
                    const recoveryStatus = Number(recoveryResponse.status);
                    throw normalizeProviderError(recoveryStatus, "PROMPT_TRANSLATION", recoveryPayload);
                }
                understood = normalizeTranslatedPrompt(
                    recoveryPayload?.result?.translated_text || recoveryPayload?.translated_text
                );
                if (
                    !understood ||
                    understood.length > MAX_PROMPT_LENGTH ||
                    hasArmenianScript(understood)
                ) {
                    throw makeError("IMAGE_PROMPT_TRANSLATION_FAILED", 502);
                }
            } catch (translationError) {
                if (signal?.aborted) throw abortReason(signal);
                translationError.promptUnderstandingRecovery = true;
                console.error("ZENIX IMAGE PROMPT UNDERSTANDING RECOVERY FAILED:", {
                    ...promptOutputDiagnostic,
                    recovery: "M2M100_ARMENIAN_TO_ENGLISH",
                    errorCode: translationError?.code || "UNKNOWN",
                    status: Number.isInteger(translationError?.status) ? translationError.status : null
                });
                throw translationError;
            }
        }
        if (hasArmenianScript(understood)) {
            console.error("ZENIX IMAGE PROMPT UNDERSTANDING DIAGNOSTIC:", {
                ...promptOutputDiagnostic,
                rejection: "OUTPUT_NOT_ENGLISH"
            });
            throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 502);
        }

        if (isZenixAdvertisingRequest(originalPrompt)) {
            understood = understood.replace(/\bZENIX\b/gi, "ZENIX");
            if (!/\bZENIX\b/.test(understood)) {
                understood = (understood + " Include the exact uppercase brand wordmark ZENIX.").trim();
            }
            if (understood.length > MAX_PROMPT_LENGTH) {
                throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 502);
            }
        }
        try {
            validateZenixAdvertisingPrompt(originalPrompt, understood);
        } catch (validationError) {
            console.error("ZENIX IMAGE PROMPT UNDERSTANDING DIAGNOSTIC:", {
                ...promptOutputDiagnostic,
                rejection: "REQUIRED_BRAND_NAME_MISSING",
                validationCode: validationError?.code || "UNKNOWN"
            });
            throw validationError;
        }
        return understood;
    }

    async function generateImage(request = {}) {
        const signal = request.signal;
        validateAbortSignal(signal);
        throwIfAborted(signal);
        const originalPrompt = typeof request.prompt === "string" ? request.prompt.trim() : "";

        if (!originalPrompt || originalPrompt.length > MAX_PROMPT_LENGTH) {
            throw makeError("INVALID_IMAGE_PROMPT", 400);
        }

        const language = detectPromptLanguage(originalPrompt);
        let translatedPrompt;
        let promptUnderstanding = "glm-4.7-flash";

        // GLM is the primary semantic interpreter for Armenian, English, Russian,
        // romanized Armenian, and mixed-language prompts. M2M100 is fallback only.
        try {
            translatedPrompt = await understandImagePrompt(originalPrompt, language, signal);
        } catch (understandingError) { // ZENIX_IMAGE_GLM_429_LANGUAGE_AWARE_FALLBACK_V2
            if (signal?.aborted) throw abortReason(signal);
            const understandingStatus = Number(understandingError?.status);

            // A shared daily Workers AI allocation is exhausted: do not call M2M100.
            if (
                understandingError?.providerReason === "DAILY_NEURONS_ALLOCATION_EXHAUSTED" ||
                understandingError?.code === "IMAGE_WORKERS_AI_DAILY_ALLOCATION_EXHAUSTED"
            ) {
                throw understandingError;
            }

            // Authentication/permission failures must never be bypassed.
            if ([401, 403].includes(understandingStatus)) {
                throw understandingError;
            }

            // A failed M2M100 recovery inside understandImagePrompt is not a GLM fallback case.
            if (understandingError?.promptUnderstandingRecovery === true) {
                throw understandingError;
            }

            // GLM 429 is recoverable by language-aware routing. Do not mislabel it as a FLUX quota.
            if (
                understandingStatus === 429 &&
                understandingError?.provider === "PROMPT_UNDERSTANDING"
            ) {
                if (language === "en") {
                    translatedPrompt = originalPrompt;
                    promptUnderstanding = "original-fallback-glm-rate-limit";
                } else if (["hy", "romanized-hy", "ru"].includes(language)) {
                    // This is the existing in-scope translator. It transliterates romanized Armenian
                    // and selects the correct source_lang for Armenian or Russian.
                    translatedPrompt = await translatePromptToEnglish(originalPrompt, language, signal);
                    promptUnderstanding = "translation-fallback-glm-rate-limit";
                } else {
                    // Mixed-language input cannot safely be assigned one M2M100 source language.
                    throw understandingError;
                }

                // Preserve the existing ZENIX advertising brand guard when GLM is rate-limited.
                if (isZenixAdvertisingRequest(originalPrompt)) {
                    translatedPrompt = translatedPrompt.replace(/\bZENIX\b/gi, "ZENIX");
                    if (!/\bZENIX\b/.test(translatedPrompt)) {
                        translatedPrompt = (translatedPrompt + " Include the exact uppercase brand wordmark ZENIX.").trim();
                    }
                    if (translatedPrompt.length > MAX_PROMPT_LENGTH) {
                        throw makeError("IMAGE_PROMPT_UNDERSTANDING_FAILED", 502);
                    }
                    validateZenixAdvertisingPrompt(originalPrompt, translatedPrompt);
                }

                console.warn("ZENIX IMAGE PROMPT UNDERSTANDING FALLBACK:", {
                    provider: "PROMPT_UNDERSTANDING",
                    status: understandingStatus,
                    promptLanguage: language,
                    fallback: language === "en"
                        ? "ORIGINAL_ENGLISH"
                        : language === "ru"
                            ? "M2M100_RUSSIAN_TO_ENGLISH"
                            : "M2M100_ARMENIAN_TO_ENGLISH"
                });
            } else {
                // Preserve the established non-429 fallback and advertising safeguards.
                if (isZenixAdvertisingRequest(originalPrompt)) {
                    if (understandingError?.code === "IMAGE_PROMPT_UNDERSTANDING_FAILED") {
                        throw understandingError;
                    }
                    throw makeError("IMAGE_PROMPT_UNDERSTANDING_REQUIRED", 422);
                }

                if (language === "en") {
                    translatedPrompt = originalPrompt;
                    promptUnderstanding = "original-fallback";
                } else if (language === "mixed") {
                    throw makeError("IMAGE_PROMPT_UNDERSTANDING_REQUIRED", 422);
                } else {
                    translatedPrompt = await translatePromptToEnglish(originalPrompt, language, signal);
                    promptUnderstanding = "translation-fallback";
                }
            }
        }

        validateSpatialSceneConstraints(originalPrompt, translatedPrompt);
        const prompt = [
            translatedPrompt,
            "Follow the image description exactly. Do not add unrelated subjects or objects. Preserve the requested subject, exact text, quantity, placement, colors, background, composition, and explicit restrictions.",
            "Unless explicitly requested otherwise, use close-to-medium framing: keep each main requested subject large, clear, and visually prominent; avoid tiny distant subjects and excessive empty background. For multiple main subjects, preserve natural relative scale and requested positions while keeping each clearly visible. Avoid accidental cropping. Explicit size, distance, perspective, and framing instructions always take priority."
        ].join(" ");

        if (!prompt || prompt.length > MAX_PROMPT_LENGTH) {
            throw makeError("INVALID_IMAGE_PROMPT", 400);
        }

        throwIfAborted(signal);
        const generated = await executeImageProviderFallback({
            registry: providerRegistry,
            signal,
            onProviderStart: request.onProviderStart,
            adapters: {
                async cloudflare_flux(adapterOptions = {}) {
                    const providerSignal = adapterOptions.signal || signal;
                    throwIfAborted(providerSignal);
                    const providerUrl = endpointFor(DEFAULT_IMAGE_MODEL);
                    const providerBody = JSON.stringify({ prompt, steps: DEFAULT_STEPS });
                    let response;
                    try {
                        response = await fetchImpl(providerUrl, {
                            method: "POST",
                            headers: requestHeaders,
                            body: providerBody,
                            signal: createTimeoutSignal(providerSignal, timeoutMs)
                        });
                        throwIfAborted(providerSignal);
                    } catch (providerError) {
                        if (providerSignal?.aborted) throw abortReason(providerSignal);
                        if (providerError?.name === "TimeoutError" || providerError?.name === "AbortError") {
                            throw makeError("CLOUDFLARE_IMAGE_TIMEOUT", 408);
                        }
                        throw makeError("CLOUDFLARE_IMAGE_NETWORK_FAILED", 502);
                    }

                    let payload;
                    try {
                        payload = await response.json();
                    } catch {
                        if (providerSignal?.aborted) throw abortReason(providerSignal);
                        throw makeError("CLOUDFLARE_IMAGE_RESPONSE_INVALID", 502);
                    }
                    throwIfAborted(providerSignal);

                    if (!response.ok || payload?.success === false) {
                        const providerError = Array.isArray(payload?.errors) ? payload.errors[0] : null;
                        const providerCode = Number(providerError?.code);
                        const providerMessage = typeof providerError?.message === "string" ? providerError.message : "";
                        const status = Number(response.status);
                        if (status === 401 || status === 403) {
                            throw makeError("CLOUDFLARE_IMAGE_AUTH_FAILED", status);
                        }
                        if (status === 429 && (providerCode === 3036 || /daily limit|free allocation/i.test(providerMessage))) {
                            throw makeError("CLOUDFLARE_IMAGE_DAILY_LIMIT_REACHED", 429);
                        }
                        if (status === 429) throw makeError("CLOUDFLARE_IMAGE_RATE_LIMITED", 429);
                        if (status >= 400 && status < 500) {
                            throw makeError("CLOUDFLARE_IMAGE_REQUEST_REJECTED", status);
                        }
                        throw makeError("CLOUDFLARE_IMAGE_PROVIDER_FAILED", 502);
                    }

                    const decoded = decodeImageOutput(payload?.result || payload);
                    return {
                        buffer: decoded.buffer,
                        mimeType: decoded.mimeType,
                        extension: decoded.extension,
                        model: DEFAULT_IMAGE_MODEL
                    };
                },
                ...(aiHordeAdapter ? {
                    async ai_horde(adapterOptions = {}) {
                        return aiHordeAdapter.generateImage(prompt, {
                            onAccepted: request.onProviderAccepted,
                            signal: adapterOptions.signal || signal
                        });
                    }
                } : {}),
                async pollinations_classic(adapterOptions = {}) {
                    const providerSignal = adapterOptions.signal || signal;
                    throwIfAborted(providerSignal);
                    await reservePollinationsSlot(providerSignal);
                    const dimensions = selectPollinationsImageDimensions(prompt);
                    const pollinationsUrl = POLLINATIONS_CLASSIC_IMAGE_ENDPOINT + "/" +
                        encodeURIComponent(prompt) + "?width=" + dimensions.width + "&height=" + dimensions.height;

                    let response;
                    try {
                        response = await fetchImpl(pollinationsUrl, {
                            method: "GET",
                            headers: { "Accept": "image/jpeg" },
                            signal: createTimeoutSignal(providerSignal, timeoutMs)
                        });
                        throwIfAborted(providerSignal);
                    } catch (providerError) {
                        if (providerSignal?.aborted) throw abortReason(providerSignal);
                        if (providerError?.name === "TimeoutError" || providerError?.name === "AbortError") {
                            throw makeError("POLLINATIONS_CLASSIC_TIMEOUT", 408);
                        }
                        throw makeError("POLLINATIONS_CLASSIC_NETWORK_FAILED", 502);
                    }

                    if (!response.ok) {
                        const status = Number(response.status);
                        const retryAfter = parsePollinationsRetryAfter(
                            response.headers?.get("retry-after"),
                            nowImpl()
                        );
                        if (retryAfter) await extendPollinationsCooldown(retryAfter);
                        if (status === 402) {
                            throw createPollinationsError(
                                "POLLINATIONS_CLASSIC_FREE_LIMIT",
                                402,
                                retryAfter || POLLINATIONS_CLASSIC_INTERVAL_MS / 1000
                            );
                        }
                        if (status === 429) {
                            throw createPollinationsError(
                                "POLLINATIONS_CLASSIC_RATE_LIMITED",
                                429,
                                retryAfter || POLLINATIONS_CLASSIC_INTERVAL_MS / 1000
                            );
                        }
                        if (status === 401 || status === 403) {
                            throw makeError("POLLINATIONS_CLASSIC_AUTH_FAILED", status);
                        }
                        if (status >= 400 && status < 500) {
                            throw makeError("POLLINATIONS_CLASSIC_REQUEST_REJECTED", status);
                        }
                        throw makeError("POLLINATIONS_CLASSIC_PROVIDER_FAILED", 502);
                    }

                    let buffer;
                    try {
                        buffer = Buffer.from(await response.arrayBuffer());
                    } catch {
                        if (providerSignal?.aborted) throw abortReason(providerSignal);
                        throw makeError("POLLINATIONS_CLASSIC_RESPONSE_INVALID", 502);
                    }
                    throwIfAborted(providerSignal);
                    const mimeType = String(response.headers?.get("content-type") || "")
                        .split(";")[0].trim().toLowerCase();
                    const extension = IMAGE_FORMATS[mimeType];
                    if (!extension || buffer.length < 1 || buffer.length > MAX_IMAGE_BYTES ||
                        !validateImageSignature(buffer, mimeType)) {
                        throw makeError("POLLINATIONS_CLASSIC_IMAGE_INVALID", 502);
                    }
                    return { buffer, mimeType, extension, model: "sana" };
                }
            }
        });

        return Object.freeze({
            buffer: generated.buffer,
            mimeType: generated.mimeType,
            extension: generated.extension,
            model: generated.model,
            providerId: generated.providerId,
            interactionId: null,
            promptLanguage: language,
            translatedPrompt,
            promptUnderstanding
        });
    }

    async function resumeAiHordeImage(providerRequest, resumeOptions = {}) {
        const signal = resumeOptions?.signal;
        validateAbortSignal(signal);
        throwIfAborted(signal);
        if (
            !aiHordeAdapter ||
            !providerRequest ||
            typeof providerRequest !== "object" ||
            providerRequest.providerId !== "ai_horde" ||
            typeof providerRequest.requestId !== "string" ||
            !/^[A-Za-z0-9_-]{8,128}$/.test(providerRequest.requestId) ||
            !Number.isSafeInteger(providerRequest.acceptedAt) ||
            providerRequest.acceptedAt <= 0
        ) {
            throw makeError("IMAGE_GENERATION_HORDE_RECOVERY_UNAVAILABLE", 503);
        }

        // Recovery must poll the already accepted external request. It must not
        // reinterpret the prompt or submit a second AI Horde job.
        const resumed = await aiHordeAdapter.resumeImage(
            providerRequest.requestId,
            { acceptedAt: providerRequest.acceptedAt, signal }
        );

        return Object.freeze({
            buffer: resumed.buffer,
            mimeType: resumed.mimeType,
            extension: resumed.extension,
            model: resumed.model,
            providerId: "ai_horde",
            interactionId: null,
            promptLanguage: null,
            translatedPrompt: null,
            promptUnderstanding: "recovered_ai_horde_request"
        });
    }

    return Object.freeze({ generateImage, resumeAiHordeImage });
}

module.exports = {
    createImageGenerationService,
    createImageProviderRegistryEnvironment,
    decodeImageOutput,
    validateImageSignature,
    transliterateRomanizedArmenian,
    detectPromptLanguage,
    isZenixAdvertisingRequest,
    validateZenixAdvertisingPrompt,
    DEFAULT_IMAGE_MODEL,
    DEFAULT_TRANSLATION_MODEL,
    DEFAULT_PROMPT_UNDERSTANDING_MODEL,
    MAX_IMAGE_BYTES,
    DEFAULT_STEPS,
    parsePollinationsRetryAfter
};

module.exports.createImageProviderRegistryEnvironment = createImageProviderRegistryEnvironment;
