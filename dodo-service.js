"use strict";

const DodoPaymentsModule = require("dodopayments");
const DodoPayments =
    DodoPaymentsModule.default || DodoPaymentsModule;

const USER_ID_PATTERN = /^USER_\d{3,}$/;

const VALID_DODO_ENVIRONMENTS = new Set([
    "test_mode",
    "live_mode"
]);

let dodoClient = null;
let dodoClientEnvironment = null;
let dodoClientApiKey = null;

function getDodoEnvironment() {
    const environment = String(
        process.env.DODO_ENVIRONMENT || ""
    ).trim().toLowerCase();

    if (!VALID_DODO_ENVIRONMENTS.has(environment)) {
        throw new Error("DODO_ENVIRONMENT_INVALID");
    }

    return environment;
}

function getDodoMetadataEnvironment() {
    return getDodoEnvironment() === "live_mode"
        ? "live"
        : "test";
}

function getDodoProductId(planCode) {
    const environment = getDodoEnvironment();
    let variableName;

    if (planCode === "PRO") {
        variableName = environment === "live_mode"
            ? "DODO_LIVE_PRO_PRODUCT_ID"
            : "DODO_PRO_PRODUCT_ID";
    } else if (planCode === "ULTRA") {
        variableName = environment === "live_mode"
            ? "DODO_LIVE_PREMIUM_PRODUCT_ID"
            : "DODO_PREMIUM_PRODUCT_ID";
    } else {
        throw new Error("INVALID_BILLING_PLAN");
    }

    return String(process.env[variableName] || "").trim();
}

function getDodoWebhookKey() {
    const environment = getDodoEnvironment();

    const variableName = environment === "live_mode"
        ? "DODO_LIVE_PAYMENTS_WEBHOOK_KEY"
        : "DODO_PAYMENTS_WEBHOOK_KEY";

    const webhookKey = String(
        process.env[variableName] || ""
    ).trim();

    if (!webhookKey) {
        throw new Error("DODO_WEBHOOK_KEY_MISSING");
    }

    return webhookKey;
}

function getDodoClient() {
    const environment = getDodoEnvironment();

    const apiKeyVariable = environment === "live_mode"
        ? "DODO_LIVE_PAYMENTS_API_KEY"
        : "DODO_PAYMENTS_API_KEY";

    const apiKey = String(
        process.env[apiKeyVariable] || ""
    ).trim();

    if (!apiKey || apiKey.length < 30) {
        throw new Error("DODO_API_KEY_INVALID");
    }

    const requiredPrefix = environment === "live_mode"
        ? "dodo_live_"
        : "dodo_test_";

    if (!apiKey.startsWith(requiredPrefix)) {
        throw new Error("DODO_API_KEY_ENVIRONMENT_MISMATCH");
    }

    if (
        !dodoClient ||
        dodoClientEnvironment !== environment ||
        dodoClientApiKey !== apiKey
    ) {
        dodoClient = new DodoPayments({
            bearerToken: apiKey,
            environment,
            maxRetries: 0,
            timeout: 15000
        });

        dodoClientEnvironment = environment;
        dodoClientApiKey = apiKey;
    }

    return dodoClient;
}



async function createCheckoutSession({
    userId,
    name,
    email,
    planCode,
    attemptId = null
}) {
    if (
        typeof userId !== "string" ||
        !USER_ID_PATTERN.test(userId)
    ) {
        throw new Error("INVALID_USER_ID");
    }

    if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof email !== "string" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
        throw new Error("INVALID_CUSTOMER_DATA");
    }

    if (
        attemptId !== null &&
        (
            typeof attemptId !== "string" ||
            !/^[0-9a-f-]{36}$/i.test(attemptId)
        )
    ) {
        throw new Error("INVALID_CHECKOUT_ATTEMPT_ID");
    }

    const productId = getDodoProductId(planCode);

    if (
        typeof productId !== "string" ||
        !/^pdt_[A-Za-z0-9]+$/.test(productId)
    ) {
        throw new Error("DODO_PRODUCT_ID_INVALID");
    }

    const client = getDodoClient();

    const payload = {
        product_cart: [
            {
                product_id: productId,
                quantity: 1
            }
        ],

        customer: {
            email: email.trim().toLowerCase(),
            name: name.trim()
        },

        metadata: {
            zenix_user_id: userId,
            zenix_plan_code: planCode,
            zenix_environment: getDodoMetadataEnvironment(),
            zenix_checkout_version: "1",
            ...(attemptId
                ? { zenix_checkout_attempt_id: attemptId }
                : {})
        }
    };

    const response = await client.checkoutSessions.create(
        payload,
        attemptId
            ? { idempotencyKey: attemptId }
            : undefined
    );

    if (
        !response ||
        typeof response.session_id !== "string" ||
        typeof response.checkout_url !== "string" ||
        !response.checkout_url.startsWith("https://")
    ) {
        throw new Error("DODO_CHECKOUT_RESPONSE_INVALID");
    }

    return {
        sessionId: response.session_id,
        checkoutUrl: response.checkout_url
    };
}

async function scheduleProSubscriptionCancellation(subscriptionId) {
    if (
        typeof subscriptionId !== "string" ||
        !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)
    ) {
        throw new Error("INVALID_DODO_SUBSCRIPTION_ID");
    }

    const client = getDodoClient();

    const subscription = await client.subscriptions.update(
        subscriptionId,
        {
            cancel_at_next_billing_date: true
        }
    );

    if (
        !subscription ||
        subscription.subscription_id !== subscriptionId ||
        subscription.status !== "active" ||
        subscription.cancel_at_next_billing_date !== true
    ) {
        throw new Error("DODO_CANCELLATION_RESPONSE_INVALID");
    }

    return {
        subscriptionId,
        status: subscription.status,
        cancelAtNextBillingDate: true
    };
}

function verifyWebhookEvent(rawBody, requestHeaders) {
    if (
        typeof rawBody !== "string" ||
        rawBody.length === 0
    ) {
        throw new Error("INVALID_WEBHOOK_BODY");
    }

    if (
        !requestHeaders ||
        typeof requestHeaders !== "object" ||
        Array.isArray(requestHeaders)
    ) {
        throw new Error("INVALID_WEBHOOK_HEADERS");
    }

    const requiredHeaders = [
        "webhook-id",
        "webhook-signature",
        "webhook-timestamp"
    ];

    const normalizedHeaders = {};

    for (const headerName of requiredHeaders) {
        const entry = Object.entries(requestHeaders).find(
            ([name]) => name.toLowerCase() === headerName
        );

        const value = entry ? entry[1] : undefined;

        if (
            typeof value !== "string" ||
            !value.trim()
        ) {
            throw new Error("MISSING_DODO_WEBHOOK_HEADER");
        }

        normalizedHeaders[headerName] = value.trim();
    }

    const webhookKey = getDodoWebhookKey();
    const client = getDodoClient();

    return client.webhooks.unwrap(rawBody, {
        headers: normalizedHeaders,
        key: webhookKey
    });
}

module.exports = {
    getDodoClient,
    getDodoEnvironment,
    getDodoMetadataEnvironment,
    getDodoProductId,
    createCheckoutSession,
    scheduleProSubscriptionCancellation,
    verifyWebhookEvent
};
