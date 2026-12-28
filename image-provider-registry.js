"use strict";

const PAID_PROVIDER_APPROVAL_PHRASE = "I_APPROVE_PAID_IMAGE_API_USAGE";

const PROVIDERS = Object.freeze([
    Object.freeze({
        id: "cloudflare_flux",
        name: "Cloudflare Workers AI FLUX.1 Schnell",
        model: "@cf/black-forest-labs/flux-1-schnell",
        priority: 10,
        costClass: "free-allocation-with-possible-paid-overage",
        paid: false,
        credentialEnv: Object.freeze(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_CLOUDFLARE_ENABLED",
        defaultEnabled: true,
        limits: "Workers AI Free allocation: 10,000 Neurons/day. Paid Workers accounts may bill usage above the free allocation.",
        docsUrl: "https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/"
    }),
    Object.freeze({
        id: "ai_horde",
        name: "AI Horde Community Image Workers",
        model: "community-selected",
        priority: 15,
        costClass: "free-community-kudos",
        paid: false,
        credentialEnv: Object.freeze(["ZENIX_AI_HORDE_API_KEY"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_AI_HORDE_ENABLED",
        defaultEnabled: false,
        limits: "Personal API key and account Kudos; community GPU workers and shared queue; no paid top-up.",
        docsUrl: "https://aihorde.net/api/"
    }),
    Object.freeze({
        id: "pollinations_classic",
        name: "Pollinations Classic",
        model: "sana",
        priority: 20,
        costClass: "free-limited-watermarked",
        paid: false,
        credentialEnv: Object.freeze([]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_POLLINATIONS_ENABLED",
        defaultEnabled: false,
        limits: "No key; one image per 45 seconds per source IP; output fits within 768x768; Pollinations wordmark is embedded.",
        docsUrl: "https://gen.pollinations.ai/docs/description/introduction"
    }),
    Object.freeze({
        id: "google_gemini_image",
        name: "Google Gemini Image",
        model: "gemini-3.1-flash-image",
        priority: 30,
        costClass: "paid",
        paid: true,
        credentialEnv: Object.freeze(["GEMINI_API_KEY"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_GEMINI_ENABLED",
        defaultEnabled: false,
        limits: "Paid image generation API; no free tier listed for this image model in current pricing documentation.",
        docsUrl: "https://ai.google.dev/gemini-api/docs/image-generation"
    }),
    Object.freeze({
        id: "fal_ai",
        name: "fal.ai Image Generation",
        model: "fal-ai/flux/schnell",
        priority: 40,
        costClass: "paid-per-megapixel",
        paid: true,
        credentialEnv: Object.freeze(["FAL_KEY"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_FAL_ENABLED",
        defaultEnabled: false,
        limits: "Usage billed by model; the listed FLUX Schnell endpoint is priced per megapixel.",
        docsUrl: "https://fal.ai/models/fal-ai/flux/schnell/api"
    }),
    Object.freeze({
        id: "replicate",
        name: "Replicate Image Models",
        model: "model-specific",
        priority: 50,
        costClass: "free-limited-or-paid-per-model-usage",
        paid: true,
        credentialEnv: Object.freeze(["REPLICATE_API_TOKEN"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_REPLICATE_ENABLED",
        defaultEnabled: false,
        limits: "Some models have limited free runs; many are billed by compute time or input/output. Treat as paid unless the exact model is verified free.",
        docsUrl: "https://replicate.com/docs/reference/http"
    }),
    Object.freeze({
        id: "openai_images",
        name: "OpenAI Images API",
        model: "gpt-image-2.6-flare",
        priority: 60,
        costClass: "paid-token-usage",
        paid: true,
        credentialEnv: Object.freeze(["OPENAI_API_KEY"]),
        enableEnv: "ZENIX_IMAGE_PROVIDER_OPENAI_ENABLED",
        defaultEnabled: false,
        limits: "Image and text token usage is billed separately from ChatGPT subscriptions.",
        docsUrl: "https://developers.openai.com/api/docs/guides/image-generation"
    })
]);

function readBooleanFlag(value, fallback) {
    if (typeof value !== "string") return fallback;
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return fallback;
}

function hasCredential(env, key) {
    const value = env[key];
    return typeof value === "string" && value.trim().length > 0;
}

function createImageProviderRegistry(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_REGISTRY_OPTIONS");
    }

    const env = options.env === undefined ? process.env : options.env;
    if (!env || typeof env !== "object" || Array.isArray(env)) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_REGISTRY_ENV");
    }

    const paidApprovalGranted = env.ZENIX_IMAGE_PAID_PROVIDER_APPROVAL === PAID_PROVIDER_APPROVAL_PHRASE;

    function getProviderStatus(providerId) {
        const definition = PROVIDERS.find(provider => provider.id === providerId);
        if (!definition) return null;

        const explicitlyEnabled = readBooleanFlag(
            env[definition.enableEnv],
            definition.defaultEnabled
        );
        const credentialsConfigured = definition.credentialEnv.every(key => hasCredential(env, key));
        const paidApprovalRequired = definition.paid && !paidApprovalGranted;
        const enabled = explicitlyEnabled && !paidApprovalRequired;
        const available = enabled && credentialsConfigured;

        let reason = null;
        if (paidApprovalRequired) reason = "PAID_PROVIDER_LOCKED_NO_APPROVAL";
        else if (!explicitlyEnabled) reason = "PROVIDER_DISABLED";
        else if (!credentialsConfigured) reason = definition.credentialEnv.length
            ? "PROVIDER_CREDENTIALS_MISSING"
            : null;

        return Object.freeze({
            id: definition.id,
            name: definition.name,
            model: definition.model,
            priority: definition.priority,
            costClass: definition.costClass,
            paid: definition.paid,
            enabled,
            available,
            credentialsConfigured,
            reason,
            limits: definition.limits,
            docsUrl: definition.docsUrl
        });
    }

    function getProviderCatalog() {
        return PROVIDERS.map(provider => getProviderStatus(provider.id));
    }

    function getActiveProviders() {
        return getProviderCatalog()
            .filter(provider => provider.available)
            .sort((a, b) => a.priority - b.priority);
    }

    function selectNextFallback(currentProviderId, attemptedProviderIds, error) {
        const attempted = new Set(Array.isArray(attemptedProviderIds) ? attemptedProviderIds : []);
        attempted.add(currentProviderId);

        // Only a definite HTTP 429 is eligible for automatic fallback.
        // Timeouts, network failures, and 5xx outcomes can be ambiguous and must not be retried.
        if (Number(error?.status) !== 429) return null;

        return getActiveProviders().find(provider => !attempted.has(provider.id)) || null;
    }

    return Object.freeze({
        getProviderCatalog,
        getProviderStatus,
        getActiveProviders,
        selectNextFallback
    });
}

module.exports = {
    createImageProviderRegistry,
    PAID_PROVIDER_APPROVAL_PHRASE,
    PROVIDER_IDS: Object.freeze(PROVIDERS.map(provider => provider.id))
};
