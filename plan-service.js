"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const lockfile = require("proper-lockfile");
const {
    withLocalUserStorageLock
} = require("./local-user-storage-lock");const {
    getLocalTesterAccess,
    getLocalTesterMetricLimit,
    getLocalTesterImageGenerationUsage,
    applyLocalTesterSnapshot
} = require("./local-tester-access");
const {
    DEFAULT_PLAN_CODE,
    getPlanDefinition
} = require("./plan-config");

const {
    getPlanPeriod,
    createDefaultPlanState,
    ensureLocalPlanStorage,
    createEmptyUsageState,
    isValidPlanState,
    isValidUsageState
} = require("./plan-storage");

const USER_ID_PATTERN = /^USER_\d{3,}$/;

const METRIC_MAP = Object.freeze({
    image_analysis: "imageAnalysis",
    image_generation: "imageGeneration",
    image_editing: "imageEditing",
    document_analysis: "documentAnalysis",
    video_analysis: "videoAnalysis",
    video_generation: "videoGeneration"
});

const VALID_STATUSES = new Set([
    "ACTIVE",
    "PAST_DUE",
    "CANCELLED",
    "EXPIRED"
]);

const QUOTA_PERIOD_MS = 24 * 60 * 60 * 1000;

const LEGACY_QUOTA_RESET_POLICIES = Object.freeze({
    FREE: "CALENDAR_MONTH",
    PRO: "BILLING_PERIOD",
    ULTRA: "ROLLING_30_DAYS"
});

function validateUserId(userId) {
    if (
        typeof userId !== "string" ||
        !USER_ID_PATTERN.test(userId)
    ) {
        throw new Error("INVALID_USER_ID");
    }
}

function getPlanEntitlements(planCode) {
    const definition = getPlanDefinition(planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    return JSON.parse(JSON.stringify(definition));
}

function getMetricLimit(planCode, metric) {
    const definition = getPlanDefinition(planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    if (metric === "video_duration_seconds") {
        const limit =
            definition.attachments.dailyVideoDurationSeconds;

        return {
            limit,
            configured: Number.isSafeInteger(limit) && limit >= 0
        };
    }

    const quotaKey = METRIC_MAP[metric];

    if (!quotaKey) {
        throw new Error("INVALID_USAGE_METRIC");
    }

    return {
        limit: definition.quotas[quotaKey],
        configured: Number.isSafeInteger(definition.quotas[quotaKey])
    };
}

function getMetricLimitForUsage(options, planCode, metric, now, usage) {
    const standardLimit = getMetricLimit(planCode, metric);
    const storageMode = options.storageMode ||
        (options.dbPool ? "neon" : "local");
    const testerAccess = getLocalTesterAccess({
        userId: options.userId,
        storageMode,
        environment: process.env.ZENIX_ENVIRONMENT,
        now
    });
    const testerLimit = testerAccess
        ? getLocalTesterMetricLimit(metric)
        : null;

    if (testerLimit === null) {
        return standardLimit;
    }

    const testerUsage = metric === "image_generation"
        ? getLocalTesterImageGenerationUsage(
            usage?.reservations,
            testerAccess
        )
        : null;

    return {
        limit: testerLimit,
        configured: true,
        testerUsage,
        testerOverride: true
    };
}

function createUsageLimitExceededError(planState, limitInfo) {
    const error = new Error("USAGE_LIMIT_EXCEEDED");
    const resetAt = planState?.quotaPeriodEnd;
    if (limitInfo?.testerOverride !== true &&
        typeof resetAt === "string" && Number.isFinite(Date.parse(resetAt))) {
        error.resetAt = resetAt;
    }
    return error;
}

function getUsageReservationExpiresAt(options, metric, now) {
    if (metric === "image_generation") {
        const storageMode = options.storageMode ||
            (options.dbPool ? "neon" : "local");
        const testerAccess = getLocalTesterAccess({
            userId: options.userId,
            storageMode,
            environment: process.env.ZENIX_ENVIRONMENT,
            now
        });

        if (testerAccess) {
            return testerAccess.expiresAt;
        }
    }

    const defaultExpiration = now.getTime() + USAGE_RESERVATION_TTL_MS;
    return new Date(defaultExpiration).toISOString();
}
function getPlanSnapshot(planState, usageState = null, now = new Date()) {
    if (
        !planState ||
        typeof planState !== "object" ||
        !getPlanDefinition(planState.planCode) ||
        !VALID_STATUSES.has(planState.status)
    ) {
        throw new Error("INVALID_PLAN_STATE");
    }

    const storedPlanCode = planState.planCode;

    let effectivePlanCode = storedPlanCode;

    if (storedPlanCode !== DEFAULT_PLAN_CODE) {
        const expiresAt = planState.expiresAt
            ? Date.parse(planState.expiresAt)
            : NaN;

        const cancelledButValid =
            planState.status === "CANCELLED" &&
            Number.isFinite(expiresAt) &&
            expiresAt > now.getTime();

        const activeAndValid =
            planState.status === "ACTIVE" &&
            Number.isFinite(expiresAt) &&
            expiresAt > now.getTime();

        if (!cancelledButValid && !activeAndValid) {
            effectivePlanCode = DEFAULT_PLAN_CODE;
        }
    }

    const definition = getPlanEntitlements(effectivePlanCode);

    return {
        planCode: effectivePlanCode,
        storedPlanCode,
        status: planState.status,
        startedAt: planState.startedAt,
        expiresAt: planState.expiresAt,
        quotaResetPolicy: definition.quotaResetPolicy,
        quotaPeriodStart: planState.quotaPeriodStart,
        quotaPeriodEnd: planState.quotaPeriodEnd,
        quotas: definition.quotas,
        attachments: definition.attachments,
        usage: usageState
    };
}

function ensureLocalPlanForUser(
    usersDirectory,
    userId,
    now = new Date()
) {
    validateUserId(userId);

    const storage = ensureLocalPlanStorage(
        usersDirectory,
        userId,
        now
    );

    return getPlanSnapshot(
        storage.plan,
        storage.usage,
        now
    );
}

function normalizeDatabasePlan(row) {
    if (!row) {
        throw new Error("USER_PLAN_NOT_FOUND");
    }

    if (!getPlanDefinition(row.plan_code)) {
        throw new Error("INVALID_DATABASE_PLAN_CODE");
    }

    if (!VALID_STATUSES.has(row.status)) {
        throw new Error("INVALID_DATABASE_PLAN_STATUS");
    }

    const definition = getPlanDefinition(row.plan_code);

    if (
        row.quota_reset_policy !== definition.quotaResetPolicy &&
        row.quota_reset_policy !==
            LEGACY_QUOTA_RESET_POLICIES[row.plan_code]
    ) {
        throw new Error("DATABASE_PLAN_POLICY_MISMATCH");
    }

    function iso(value) {
        if (value === null || value === undefined) {
            return null;
        }

        const date = new Date(value);

        if (!Number.isFinite(date.getTime())) {
            throw new Error("INVALID_DATABASE_PLAN_DATE");
        }

        return date.toISOString();
    }

    return {
        userId: row.user_id,
        planCode: row.plan_code,
        status: row.status,
        quotaResetPolicy: row.quota_reset_policy,
        startedAt: iso(row.started_at),
        expiresAt: iso(row.expires_at),
        quotaPeriodStart: iso(row.quota_period_start),
        quotaPeriodEnd: iso(row.quota_period_end),
        cancelAtPeriodEnd: row.cancel_at_period_end === true,
        billingProvider: row.billing_provider || null,
        externalSubscriptionId:
            row.external_subscription_id || null
    };
}

async function insertPlanEvent(
    client,
    userId,
    previousPlanCode,
    newPlanCode,
    eventType,
    source,
    referenceId = null
) {
    await client.query(
        `INSERT INTO public.zenix_user_plan_events (
            event_id,
            user_id,
            previous_plan_code,
            new_plan_code,
            event_type,
            source,
            reference_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
            crypto.randomUUID(),
            userId,
            previousPlanCode,
            newPlanCode,
            eventType,
            source,
            referenceId
        ]
    );
}

async function createNeonFreePlanInTransaction(
    client,
    userId,
    now = new Date()
) {
    validateUserId(userId);

    if (!client || typeof client.query !== "function") {
        throw new Error("INVALID_DATABASE_CLIENT");
    }

    const plan = createDefaultPlanState(
        DEFAULT_PLAN_CODE,
        now
    );

    const result = await client.query(
        `INSERT INTO public.zenix_user_plans (
            user_id,
            plan_code,
            status,
            quota_reset_policy,
            started_at,
            expires_at,
            quota_period_start,
            quota_period_end
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (user_id) DO NOTHING`,
        [
            userId,
            plan.planCode,
            plan.status,
            plan.quotaResetPolicy,
            plan.startedAt,
            plan.expiresAt,
            plan.quotaPeriodStart,
            plan.quotaPeriodEnd
        ]
    );

    if (result.rowCount !== 1) {
        throw new Error("USER_PLAN_ALREADY_EXISTS");
    }

    await insertPlanEvent(
        client,
        userId,
        null,
        DEFAULT_PLAN_CODE,
        "REGISTERED_FREE",
        "REGISTRATION"
    );

    return plan;
}


async function expireNeonPaidPlanInTransaction(
    client,
    userId,
    now = new Date(),
    expectedSubscriptionId = null
) {
    if (!client || typeof client.query !== "function") {
        throw new Error("INVALID_DATABASE_CLIENT");
    }

    validateUserId(userId);

    if (
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime())
    ) {
        throw new Error("INVALID_EXPIRY_DATE");
    }

    // Lock and read the complete plan inside the caller's transaction.
    const result = await client.query(
        "SELECT " +
        "user_id, plan_code, status, quota_reset_policy, " +
        "started_at, expires_at, quota_period_start, quota_period_end, " +
        "cancel_at_period_end, billing_provider, external_subscription_id " +
        "FROM public.zenix_user_plans " +
        "WHERE user_id = $1 " +
        "FOR UPDATE",
        [userId]
    );

    const row = result.rows[0];

    if (!row) {
        throw new Error("USER_PLAN_NOT_FOUND");
    }

    const plan = normalizeDatabasePlan(row);

    // A delayed webhook must never expire another subscription.
    if (
        expectedSubscriptionId !== null &&
        (
            typeof expectedSubscriptionId !== "string" ||
            !/^sub_[A-Za-z0-9]+$/.test(expectedSubscriptionId) ||
            plan.planCode !== "PRO" ||
            plan.billingProvider !== "DODO" ||
            plan.externalSubscriptionId !== expectedSubscriptionId
        )
    ) {
        return plan;
    }

    const paidPlanExpired =
        plan.planCode !== DEFAULT_PLAN_CODE &&
        (
            plan.status === "EXPIRED" ||
            (
                plan.expiresAt &&
                Date.parse(plan.expiresAt) <= now.getTime()
            )
        );

    // An active or still-valid paid plan must remain unchanged.
    if (!paidPlanExpired) {
        return plan;
    }

    const freePlan = createDefaultPlanState(
        DEFAULT_PLAN_CODE,
        now
    );

    const previousPlanCode = plan.planCode;
    const referenceId = plan.externalSubscriptionId;

    const updated = await client.query(
        "UPDATE public.zenix_user_plans " +
        "SET " +
        "plan_code = 'FREE', " +
        "status = 'ACTIVE', " +
        "quota_reset_policy = 'ROLLING_24_HOURS', " +
        "started_at = $2, " +
        "expires_at = NULL, " +
        "quota_period_start = $3, " +
        "quota_period_end = $4, " +
        "cancel_at_period_end = FALSE, " +
        "billing_provider = NULL, " +
        "external_subscription_id = NULL, " +
        "updated_at = NOW() " +
        "WHERE user_id = $1 " +
        "RETURNING " +
        "user_id, plan_code, status, quota_reset_policy, " +
        "started_at, expires_at, quota_period_start, quota_period_end, " +
        "cancel_at_period_end, billing_provider, external_subscription_id",
        [
            userId,
            freePlan.startedAt,
            freePlan.quotaPeriodStart,
            freePlan.quotaPeriodEnd
        ]
    );

    if (updated.rowCount !== 1) {
        throw new Error("EXPIRED_PLAN_RESET_FAILED");
    }

    // Preserve the existing expiration event format.
    await insertPlanEvent(
        client,
        userId,
        previousPlanCode,
        DEFAULT_PLAN_CODE,
        "EXPIRED",
        "SYSTEM",
        referenceId
    );

    return normalizeDatabasePlan(updated.rows[0]);
}

async function ensureNeonPlanForUser(dbPool, userId, now = new Date(), transactionClient = null) {
    validateUserId(userId);

    if (!dbPool || typeof dbPool.connect !== "function") {
        throw new Error("DATABASE_NOT_AVAILABLE");
    }

    if (
        transactionClient !== null &&
        (!transactionClient || typeof transactionClient.query !== "function")
    ) {
        throw new Error("INVALID_NEON_PLAN_TRANSACTION_CLIENT");
    }

    const ownsClient = transactionClient === null;
    const client = ownsClient ? await dbPool.connect() : transactionClient;
    let transactionStarted = false;

    try {
        if (ownsClient) {
            await client.query("BEGIN");
            transactionStarted = true;
        }

        let result = await client.query(
            `SELECT
                user_id,
                plan_code,
                status,
                quota_reset_policy,
                started_at,
                expires_at,
                quota_period_start,
                quota_period_end,
                cancel_at_period_end,
                billing_provider,
                external_subscription_id
             FROM public.zenix_user_plans
             WHERE user_id = $1
             FOR UPDATE`,
            [userId]
        );

        let row = result.rows[0];

        // Հին Neon հաշիվը դեռ փաթեթ չունի։
        if (!row) {
            const plan = createDefaultPlanState(
                DEFAULT_PLAN_CODE,
                now
            );

            const inserted = await client.query(
                `INSERT INTO public.zenix_user_plans (
                    user_id,
                    plan_code,
                    status,
                    quota_reset_policy,
                    started_at,
                    expires_at,
                    quota_period_start,
                    quota_period_end
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (user_id) DO NOTHING`,
                [
                    userId,
                    plan.planCode,
                    plan.status,
                    plan.quotaResetPolicy,
                    plan.startedAt,
                    plan.expiresAt,
                    plan.quotaPeriodStart,
                    plan.quotaPeriodEnd
                ]
            );

            if (inserted.rowCount === 1) {
                await insertPlanEvent(
                    client,
                    userId,
                    null,
                    DEFAULT_PLAN_CODE,
                    "MIGRATED_TO_FREE",
                    "MIGRATION"
                );
            }

            // Կրկին կարդում ենք՝ զուգահեռ գրանցման դեպքում
            // արդեն ստեղծված փաթեթը ճիշտ ստանալու համար։
            result = await client.query(
                `SELECT
                    user_id,
                    plan_code,
                    status,
                    quota_reset_policy,
                    started_at,
                    expires_at,
                    quota_period_start,
                    quota_period_end,
                    cancel_at_period_end,
                    billing_provider,
                    external_subscription_id
                 FROM public.zenix_user_plans
                 WHERE user_id = $1
                 FOR UPDATE`,
                [userId]
            );

            row = result.rows[0];
        }

        if (!row) {
            throw new Error("USER_PLAN_NOT_FOUND");
        }

        let plan = normalizeDatabasePlan(row);

        const paidPlanExpired =
            plan.planCode !== DEFAULT_PLAN_CODE &&
            (
                plan.status === "EXPIRED" ||
                (
                    plan.expiresAt &&
                    Date.parse(plan.expiresAt) <= now.getTime()
                )
            );

        // Ժամկետանց վճարովի փաթեթը վերադարձնում ենք FREE-ի։
        if (paidPlanExpired) {
            const freePlan = createDefaultPlanState(
                DEFAULT_PLAN_CODE,
                now
            );

            const previousPlanCode = plan.planCode;
            const referenceId = plan.externalSubscriptionId;

            const updated = await client.query(
                `UPDATE public.zenix_user_plans
                 SET
                    plan_code = 'FREE',
                    status = 'ACTIVE',
                    quota_reset_policy = 'ROLLING_24_HOURS',
                    started_at = $2,
                    expires_at = NULL,
                    quota_period_start = $3,
                    quota_period_end = $4,
                    cancel_at_period_end = FALSE,
                    billing_provider = NULL,
                    external_subscription_id = NULL,
                    updated_at = NOW()
                 WHERE user_id = $1
                 RETURNING
                    user_id,
                    plan_code,
                    status,
                    quota_reset_policy,
                    started_at,
                    expires_at,
                    quota_period_start,
                    quota_period_end,
                    cancel_at_period_end,
                    billing_provider,
                    external_subscription_id`,
                [
                    userId,
                    freePlan.startedAt,
                    freePlan.quotaPeriodStart,
                    freePlan.quotaPeriodEnd
                ]
            );

            await insertPlanEvent(
                client,
                userId,
                previousPlanCode,
                DEFAULT_PLAN_CODE,
                "EXPIRED",
                "SYSTEM",
                referenceId
            );

            plan = normalizeDatabasePlan(updated.rows[0]);

        } else {
            const definition = getPlanDefinition(plan.planCode);

            const storedPeriodDuration =
                Date.parse(plan.quotaPeriodEnd) -
                Date.parse(plan.quotaPeriodStart);

            const needsPolicyMigration =
                plan.quotaResetPolicy !== definition.quotaResetPolicy ||
                storedPeriodDuration !== QUOTA_PERIOD_MS;

            const periodExpired =
                Date.parse(plan.quotaPeriodEnd) <= now.getTime();

            if (needsPolicyMigration || periodExpired) {
                const period = getPlanPeriod(plan.planCode, now);

                const updated = await client.query(
                    "UPDATE public.zenix_user_plans " +
                    "SET quota_reset_policy = $2, " +
                    "quota_period_start = $3, " +
                    "quota_period_end = $4, " +
                    "updated_at = NOW() " +
                    "WHERE user_id = $1 " +
                    "RETURNING " +
                    "user_id, plan_code, status, quota_reset_policy, " +
                    "started_at, expires_at, quota_period_start, " +
                    "quota_period_end, cancel_at_period_end, " +
                    "billing_provider, external_subscription_id",
                    [
                        userId,
                        definition.quotaResetPolicy,
                        period.periodStart,
                        period.periodEnd
                    ]
                );

                plan = normalizeDatabasePlan(updated.rows[0]);
            }
        }

        if (ownsClient) {
            await client.query("COMMIT");
            transactionStarted = false;
        }

        return plan;

        } catch (error) {
        if (ownsClient && transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "PLAN SERVICE ROLLBACK ERROR:",
                    rollbackError.message
                );
            }
        }

        throw error;

    } finally {
        if (ownsClient) {
            client.release();
        }
    }
}

async function activateNeonPaidPlanInTransaction(
    client,
    {
        userId,
        planCode,
        periodStart,
        periodEnd,
        externalSubscriptionId = null,
        referenceId,
        eventType,
        cancelAtPeriodEnd = false,
        metadata = {},
        now = new Date()
    }
) {
    validateUserId(userId);

    if (!client || typeof client.query !== "function") {
        throw new Error("INVALID_DATABASE_CLIENT");
    }

    if (!["PRO", "ULTRA"].includes(planCode)) {
        throw new Error("INVALID_PAID_PLAN_CODE");
    }

    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new Error("INVALID_PLAN_DATE");
    }

    function normalizeDate(value, errorCode) {
        const date = new Date(value);

        if (!Number.isFinite(date.getTime())) {
            throw new Error(errorCode);
        }

        return date.toISOString();
    }

    const normalizedStart = normalizeDate(
        periodStart,
        "INVALID_PLAN_PERIOD_START"
    );

    const normalizedEnd = normalizeDate(
        periodEnd,
        "INVALID_PLAN_PERIOD_END"
    );

    if (
        Date.parse(normalizedEnd) <=
        Date.parse(normalizedStart)
    ) {
        throw new Error("INVALID_PLAN_PERIOD");
    }

    if (
        planCode === "PRO" &&
        (
            typeof externalSubscriptionId !== "string" ||
            !externalSubscriptionId.trim()
        )
    ) {
        throw new Error("INVALID_DODO_SUBSCRIPTION_ID");
    }

    if (
        planCode === "ULTRA" &&
        externalSubscriptionId !== null
    ) {
        throw new Error("ULTRA_MUST_NOT_HAVE_SUBSCRIPTION");
    }

    const allowedEvents = planCode === "PRO"
        ? ["UPGRADED", "RENEWED"]
        : ["PAYMENT_CONFIRMED"];

    if (!allowedEvents.includes(eventType)) {
        throw new Error("INVALID_PAID_PLAN_EVENT");
    }

    if (
        typeof referenceId !== "string" ||
        !referenceId.trim()
    ) {
        throw new Error("INVALID_BILLING_REFERENCE");
    }

    if (
        typeof cancelAtPeriodEnd !== "boolean" ||
        (planCode === "ULTRA" && cancelAtPeriodEnd)
    ) {
        throw new Error("INVALID_CANCELLATION_STATE");
    }

    if (
        !metadata ||
        typeof metadata !== "object" ||
        Array.isArray(metadata)
    ) {
        throw new Error("INVALID_BILLING_METADATA");
    }

    let metadataJson;

    try {
        metadataJson = JSON.stringify(metadata);
    } catch {
        throw new Error("INVALID_BILLING_METADATA");
    }

    const definition = getPlanDefinition(planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    let result = await client.query(
        `SELECT
            user_id,
            plan_code,
            status,
            quota_reset_policy,
            started_at,
            expires_at,
            quota_period_start,
            quota_period_end,
            cancel_at_period_end,
            billing_provider,
            external_subscription_id
         FROM public.zenix_user_plans
         WHERE user_id = $1
         FOR UPDATE`,
        [userId]
    );

    let row = result.rows[0];

    if (!row) {
        await createNeonFreePlanInTransaction(
            client,
            userId,
            now
        );

        result = await client.query(
            `SELECT
                user_id,
                plan_code,
                status,
                quota_reset_policy,
                started_at,
                expires_at,
                quota_period_start,
                quota_period_end,
                cancel_at_period_end,
                billing_provider,
                external_subscription_id
             FROM public.zenix_user_plans
             WHERE user_id = $1
             FOR UPDATE`,
            [userId]
        );

        row = result.rows[0];
    }

    if (!row) {
        throw new Error("USER_PLAN_NOT_FOUND");
    }

    const currentPlan = normalizeDatabasePlan(row);

    // Նույն վճարման կամ բաժանորդագրության իրադարձությունը
    // երկրորդ անգամ չենք կիրառում։
    const duplicateReference = await client.query(
        `SELECT event_id
         FROM public.zenix_user_plan_events
         WHERE user_id = $1
           AND event_type = $2
           AND reference_id = $3
         LIMIT 1`,
        [
            userId,
            eventType,
            referenceId
        ]
    );

    if (duplicateReference.rows.length > 0) {
        return {
            applied: false,
            reason: "REFERENCE_ALREADY_APPLIED",
            plan: currentPlan
        };
    }

    const sameSubscription =
        planCode === "PRO" &&
        currentPlan.planCode === "PRO" &&
        currentPlan.billingProvider === "DODO" &&
        currentPlan.externalSubscriptionId ===
            externalSubscriptionId;

    // Չենք թույլատրում մեկ այլ ակտիվ վճարովի փաթեթի
    // աննկատ փոխարինում և բաժանորդագրության կորուստ։
    const currentExpiry = currentPlan.expiresAt
        ? Date.parse(currentPlan.expiresAt)
        : NaN;

    const existingPaidPlanValid =
        currentPlan.planCode !== DEFAULT_PLAN_CODE &&
        (
            !Number.isFinite(currentExpiry) ||
            currentExpiry > now.getTime()
        ) &&
        ["ACTIVE", "PAST_DUE", "CANCELLED"].includes(
            currentPlan.status
        );

    if (existingPaidPlanValid && !sameSubscription) {
        throw new Error("ACTIVE_PAID_PLAN_CONFLICT");
    }

    // Հին կամ հետաձգված renewal իրադարձությունը
    // չի կարող կրճատել գործող PRO ժամանակահատվածը։
    if (
        sameSubscription &&
        currentExpiry >= Date.parse(normalizedEnd)
    ) {
        return {
            applied: false,
            reason: "STALE_BILLING_PERIOD",
            plan: currentPlan
        };
    }

    const startedAt = sameSubscription
        ? currentPlan.startedAt
        : normalizedStart;

    const nextStatus = sameSubscription &&
        currentPlan.status === "CANCELLED"
        ? "CANCELLED"
        : "ACTIVE";

    const nextCancelAtPeriodEnd = sameSubscription
        ? (
            currentPlan.cancelAtPeriodEnd ||
            cancelAtPeriodEnd
        )
        : cancelAtPeriodEnd;

    const currentQuotaPeriodDuration =
        Date.parse(currentPlan.quotaPeriodEnd) -
        Date.parse(currentPlan.quotaPeriodStart);

    const keepCurrentQuotaPeriod =
        sameSubscription &&
        currentPlan.quotaResetPolicy === definition.quotaResetPolicy &&
        currentQuotaPeriodDuration === QUOTA_PERIOD_MS &&
        Date.parse(currentPlan.quotaPeriodEnd) > now.getTime();

    const quotaPeriod = keepCurrentQuotaPeriod
        ? {
            periodStart: currentPlan.quotaPeriodStart,
            periodEnd: currentPlan.quotaPeriodEnd
        }
        : getPlanPeriod(planCode, now);

    const updated = await client.query(
        `UPDATE public.zenix_user_plans
         SET
            plan_code = $2,
            status = $10,
            quota_reset_policy = $3,
            started_at = $4,
            expires_at = $5,
            quota_period_start = $6,
            quota_period_end = $7,
            cancel_at_period_end = $8,
            billing_provider = 'DODO',
            external_subscription_id = $9,
            updated_at = NOW()
         WHERE user_id = $1
         RETURNING
            user_id,
            plan_code,
            status,
            quota_reset_policy,
            started_at,
            expires_at,
            quota_period_start,
            quota_period_end,
            cancel_at_period_end,
            billing_provider,
            external_subscription_id`,
        [
            userId,
            planCode,
            definition.quotaResetPolicy,
            startedAt,
            normalizedEnd,
            quotaPeriod.periodStart,
            quotaPeriod.periodEnd,
            nextCancelAtPeriodEnd,
            externalSubscriptionId,
            nextStatus
        ]
    );

    if (updated.rowCount !== 1) {
        throw new Error("PAID_PLAN_UPDATE_FAILED");
    }

    await client.query(
        `INSERT INTO public.zenix_user_plan_events (
            event_id,
            user_id,
            previous_plan_code,
            new_plan_code,
            event_type,
            source,
            reference_id,
            metadata
        )
        VALUES ($1, $2, $3, $4, $5, 'PAYMENT', $6, $7::jsonb)`,
        [
            crypto.randomUUID(),
            userId,
            currentPlan.planCode,
            planCode,
            eventType,
            referenceId,
            metadataJson
        ]
    );

    return {
        applied: true,
        previousPlanCode: currentPlan.planCode,
        plan: normalizeDatabasePlan(updated.rows[0])
    };
}

async function cancelNeonProPlan(
    dbPool,
    userId,
    subscriptionId,
    now = new Date()
) {
    validateUserId(userId);

    if (!dbPool || typeof dbPool.connect !== "function") {
        throw new Error("DATABASE_NOT_AVAILABLE");
    }

    if (
        typeof subscriptionId !== "string" ||
        !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)
    ) {
        throw new Error("INVALID_DODO_SUBSCRIPTION_ID");
    }

    if (
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime())
    ) {
        throw new Error("INVALID_CANCELLATION_DATE");
    }

    const client = await dbPool.connect();
    let transactionStarted = false;

    try {
        await client.query("BEGIN");
        transactionStarted = true;

        const result = await client.query(
            `SELECT
                user_id,
                plan_code,
                status,
                quota_reset_policy,
                started_at,
                expires_at,
                quota_period_start,
                quota_period_end,
                cancel_at_period_end,
                billing_provider,
                external_subscription_id
             FROM public.zenix_user_plans
             WHERE user_id = $1
             FOR UPDATE`,
            [userId]
        );

        if (result.rows.length !== 1) {
            throw new Error("USER_PLAN_NOT_FOUND");
        }

        const plan = normalizeDatabasePlan(result.rows[0]);

        if (
            plan.planCode !== "PRO" ||
            plan.billingProvider !== "DODO" ||
            plan.externalSubscriptionId !== subscriptionId
        ) {
            throw new Error("DODO_PRO_SUBSCRIPTION_MISMATCH");
        }

        const expiry = plan.expiresAt
            ? Date.parse(plan.expiresAt)
            : NaN;

        if (!Number.isFinite(expiry) || expiry <= now.getTime()) {
            throw new Error("PRO_PLAN_EXPIRED");
        }

        if (
            plan.status === "CANCELLED" &&
            plan.cancelAtPeriodEnd === true
        ) {
            await client.query("COMMIT");
            transactionStarted = false;

            return {
                applied: false,
                reason: "ALREADY_CANCELLED",
                plan
            };
        }

        if (
            plan.status !== "ACTIVE" ||
            plan.cancelAtPeriodEnd === true
        ) {
            throw new Error("PRO_PLAN_NOT_CANCELLABLE");
        }

        const updated = await client.query(
            `UPDATE public.zenix_user_plans
             SET
                status = 'CANCELLED',
                cancel_at_period_end = TRUE,
                updated_at = NOW()
             WHERE user_id = $1
               AND plan_code = 'PRO'
               AND status = 'ACTIVE'
               AND billing_provider = 'DODO'
               AND external_subscription_id = $2
               AND expires_at > $3
             RETURNING
                user_id,
                plan_code,
                status,
                quota_reset_policy,
                started_at,
                expires_at,
                quota_period_start,
                quota_period_end,
                cancel_at_period_end,
                billing_provider,
                external_subscription_id`,
            [userId, subscriptionId, now]
        );

        if (updated.rowCount !== 1) {
            throw new Error("PRO_CANCELLATION_UPDATE_FAILED");
        }

        await insertPlanEvent(
            client,
            userId,
            "PRO",
            "PRO",
            "CANCELLED",
            "PAYMENT",
            subscriptionId
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return {
            applied: true,
            plan: normalizeDatabasePlan(updated.rows[0])
        };

    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "PRO CANCELLATION ROLLBACK ERROR:",
                    rollbackError.message
                );
            }
        }

        throw error;

    } finally {
        client.release();
    }
}

// ==========================================
// ZENIX ATOMIC USAGE RESERVATIONS
// ==========================================

const USAGE_LOCK_OPTIONS = {
    stale: 30000,
    update: 10000,
    retries: {
        retries: 20,
        factor: 1.2,
        minTimeout: 50,
        maxTimeout: 500
    }
};

const USAGE_METRICS = new Set([
    ...Object.keys(METRIC_MAP),
    "video_duration_seconds"
]);

const USAGE_RESERVATION_TTL_MS =
    24 * 60 * 60 * 1000;

const USAGE_TERMINAL_RETENTION_MS =
    30 * 24 * 60 * 60 * 1000;

const ATTACHMENT_QUOTA_WINDOW_MS =
    24 * 60 * 60 * 1000;

const ATTACHMENT_QUOTA_RESERVATION_TTL_MS =
    2 * 60 * 60 * 1000;

function isValidReservationId(value) {
    return (
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    );
}
function createEmptyAttachmentQuotaState(now) {
    return {
        schemaVersion: 1,
        cycleStartedAt: now.toISOString(),
        usedFiles: 0,
        reservedFiles: 0,
        blockedUntil: null,
        reservations: {}
    };
}

function normalizeAttachmentQuotaState(rawQuota, now) {
    if (rawQuota === null || rawQuota === undefined) {
        return createEmptyAttachmentQuotaState(now);
    }

    if (
        !rawQuota ||
        typeof rawQuota !== "object" ||
        Array.isArray(rawQuota)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_STATE");
    }

    const quota = JSON.parse(JSON.stringify(rawQuota));

    if (
        quota.schemaVersion !== 1 ||
        typeof quota.cycleStartedAt !== "string" ||
        !Number.isFinite(Date.parse(quota.cycleStartedAt)) ||
        !Number.isSafeInteger(quota.usedFiles) ||
        quota.usedFiles < 0 ||
        !Number.isSafeInteger(quota.reservedFiles) ||
        quota.reservedFiles < 0 ||
        !(
            quota.blockedUntil === null ||
            (
                typeof quota.blockedUntil === "string" &&
                Number.isFinite(Date.parse(quota.blockedUntil))
            )
        ) ||
        !quota.reservations ||
        typeof quota.reservations !== "object" ||
        Array.isArray(quota.reservations)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_STATE");
    }

    let storedReservedFiles = 0;

    for (const [id, reservation] of Object.entries(quota.reservations)) {
        if (
            !isValidReservationId(id) ||
            !reservation ||
            typeof reservation !== "object" ||
            Array.isArray(reservation) ||
            !Number.isSafeInteger(reservation.units) ||
            reservation.units <= 0 ||
            reservation.units > 1000 ||
            !["RESERVED", "COMMITTED", "RELEASED", "REVERSED"].includes(
                reservation.status
            ) ||
            !getPlanDefinition(reservation.planCode) ||
            typeof reservation.createdAt !== "string" ||
            !Number.isFinite(Date.parse(reservation.createdAt)) ||
            typeof reservation.updatedAt !== "string" ||
            !Number.isFinite(Date.parse(reservation.updatedAt)) ||
            typeof reservation.expiresAt !== "string" ||
            !Number.isFinite(Date.parse(reservation.expiresAt))
        ) {
            throw new Error("INVALID_ATTACHMENT_QUOTA_RESERVATION");
        }

        if (reservation.status === "RESERVED") {
            storedReservedFiles += reservation.units;

            if (!Number.isSafeInteger(storedReservedFiles)) {
                throw new Error("ATTACHMENT_QUOTA_RESERVED_OVERFLOW");
            }
        }
    }

    if (storedReservedFiles !== quota.reservedFiles) {
        throw new Error("ATTACHMENT_QUOTA_TOTAL_MISMATCH");
    }

    const nowIso = now.toISOString();

    for (const [id, reservation] of Object.entries(quota.reservations)) {
        if (
            reservation.status === "RESERVED" &&
            Date.parse(reservation.expiresAt) <= now.getTime()
        ) {
            reservation.status = "RELEASED";
            reservation.releaseReason = "EXPIRED";
            reservation.updatedAt = nowIso;
        }

        if (
            reservation.status !== "RESERVED" &&
            now.getTime() - Date.parse(reservation.updatedAt) >
                USAGE_TERMINAL_RETENTION_MS
        ) {
            delete quota.reservations[id];
        }
    }

    let activeReservedFiles = 0;

    for (const reservation of Object.values(quota.reservations)) {
        if (reservation.status === "RESERVED") {
            activeReservedFiles += reservation.units;
        }
    }

    quota.reservedFiles = activeReservedFiles;

    if (
        quota.blockedUntil &&
        Date.parse(quota.blockedUntil) <= now.getTime() &&
        quota.reservedFiles === 0
    ) {
        quota.usedFiles = 0;
        quota.blockedUntil = null;
        quota.cycleStartedAt = nowIso;
    }

    return quota;
}

function readUsageFile(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        throw new Error("LOCAL_USAGE_STORAGE_READ_FAILED");
    }
}

function writeUsageFileIfMissing(filePath, value) {
    try {
        fs.writeFileSync(
            filePath,
            JSON.stringify(value, null, 4),
            { encoding: "utf8", flag: "wx" }
        );
    } catch (error) {
        if (error.code !== "EEXIST") {
            throw error;
        }
    }
}

function writeUsageFileAtomic(filePath, value) {
    const temporaryPath =
        filePath + ".tmp-" + process.pid + "-" + crypto.randomUUID();

    try {
        fs.writeFileSync(
            temporaryPath,
            JSON.stringify(value, null, 4),
            { encoding: "utf8", flag: "wx" }
        );

        fs.renameSync(temporaryPath, filePath);

    } catch (error) {
        try {
            if (fs.existsSync(temporaryPath)) {
                fs.unlinkSync(temporaryPath);
            }
        } catch {}

        throw error;
    }
}

function buildUsagePlanState(plan, now) {
    const snapshot = getPlanSnapshot(plan, null, now);

    // A locally expired or past-due entitlement cannot
    // retain its previous paid quota.
    if (snapshot.planCode !== plan.planCode) {
        return createDefaultPlanState(
            DEFAULT_PLAN_CODE,
            now
        );
    }

    const definition = getPlanDefinition(snapshot.planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    return {
        schemaVersion: 1,
        planCode: snapshot.planCode,
        status: "ACTIVE",
        quotaResetPolicy: definition.quotaResetPolicy,
        startedAt: plan.startedAt,
        expiresAt: plan.expiresAt,
        quotaPeriodStart: plan.quotaPeriodStart,
        quotaPeriodEnd: plan.quotaPeriodEnd,
        cancelAtPeriodEnd: plan.cancelAtPeriodEnd === true
    };
}

function ensureLocalUsagePaths(usersDirectory, userId, now) {
    validateUserId(userId);

    if (
        typeof usersDirectory !== "string" ||
        !usersDirectory.trim()
    ) {
        throw new Error("INVALID_USERS_DIRECTORY");
    }

    const root = path.resolve(usersDirectory);
    const userDirectory = path.join(root, userId);

    if (path.dirname(userDirectory) !== root) {
        throw new Error("INVALID_USER_DIRECTORY");
    }

    fs.mkdirSync(userDirectory, { recursive: true });

    const planPath = path.join(userDirectory, "plan.json");
    const usagePath = path.join(userDirectory, "usage.json");

    writeUsageFileIfMissing(
        planPath,
        createDefaultPlanState(DEFAULT_PLAN_CODE, now)
    );

    const plan = readUsageFile(planPath);

    if (!isValidPlanState(plan)) {
        throw new Error("INVALID_LOCAL_PLAN_FILE");
    }

    writeUsageFileIfMissing(
        usagePath,
        createEmptyUsageState(
            buildUsagePlanState(plan, now)
        )
    );

    return { planPath, usagePath };
}

function refreshLocalUsagePlan(plan, planPath, now) {
    if (!isValidPlanState(plan)) {
        throw new Error("INVALID_LOCAL_PLAN_FILE");
    }

    let updatedPlan = plan;

    const snapshot = getPlanSnapshot(plan, null, now);

    if (snapshot.planCode !== plan.planCode) {
        updatedPlan = createDefaultPlanState(
            DEFAULT_PLAN_CODE,
            now
        );

    } else {
        const definition = getPlanDefinition(plan.planCode);

        const storedPeriodDuration =
            Date.parse(plan.quotaPeriodEnd) -
            Date.parse(plan.quotaPeriodStart);

        const needsPolicyMigration =
            plan.quotaResetPolicy !== definition.quotaResetPolicy ||
            storedPeriodDuration !== QUOTA_PERIOD_MS;

        const periodExpired =
            Date.parse(plan.quotaPeriodEnd) <= now.getTime();

        if (needsPolicyMigration || periodExpired) {
            const period = getPlanPeriod(plan.planCode, now);

            updatedPlan = {
                ...plan,
                quotaResetPolicy: definition.quotaResetPolicy,
                quotaPeriodStart: period.periodStart,
                quotaPeriodEnd: period.periodEnd
            };
        }
    }

    if (updatedPlan !== plan) {
        writeUsageFileAtomic(planPath, updatedPlan);
    }

    return updatedPlan;
}

function normalizeUsageState(rawUsage, planState, now) {
    let usage;

    const storedAttachmentQuota =
        rawUsage &&
        typeof rawUsage === "object" &&
        !Array.isArray(rawUsage)
            ? rawUsage.attachmentQuota
            : undefined;

    if (rawUsage === null || rawUsage === undefined) {
        usage = createEmptyUsageState(planState);

    } else {
        // Migrate legacy usage: only video_generation may be absent.
        if (
            rawUsage &&
            typeof rawUsage === "object" &&
            !Array.isArray(rawUsage) &&
            rawUsage.metrics &&
            typeof rawUsage.metrics === "object" &&
            !Array.isArray(rawUsage.metrics)
        ) {
            const expectedMetricNames = Object.keys(
                createEmptyUsageState(planState).metrics
            );

            const expectedMetricSet = new Set(expectedMetricNames);

            const legacyMetricNames = expectedMetricNames.filter(
                metric => metric !== "video_generation"
            );

            const storedMetricNames = Object.keys(rawUsage.metrics);

            if (
                storedMetricNames.some(
                    metric => !expectedMetricSet.has(metric)
                ) ||
                legacyMetricNames.some(
                    metric => !Object.prototype.hasOwnProperty.call(
                        rawUsage.metrics, metric
                    )
                )
            ) {
                throw new Error("INVALID_USAGE_STATE");
            }

            if (
                !Object.prototype.hasOwnProperty.call(
                    rawUsage.metrics, "video_generation"
                )
            ) {
                rawUsage = {
                    ...rawUsage,
                    metrics: {
                        ...rawUsage.metrics,
                        video_generation: {
                            usedUnits: 0,
                            reservedUnits: 0
                        }
                    }
                };
            }
        }

        if (
            !rawUsage ||
            typeof rawUsage !== "object" ||
            Array.isArray(rawUsage)
        ) {
            throw new Error("INVALID_USAGE_STATE");
        }

        const samePeriod =
            rawUsage.periodStart === planState.quotaPeriodStart &&
            rawUsage.periodEnd === planState.quotaPeriodEnd;

        if (!samePeriod) {
            // Validate the old period before resetting it.
            const oldPlanState = {
                ...planState,
                quotaPeriodStart: rawUsage.periodStart,
                quotaPeriodEnd: rawUsage.periodEnd
            };

            if (
                !isValidPlanState(oldPlanState) ||
                !isValidUsageState(rawUsage, oldPlanState)
            ) {
                throw new Error("INVALID_USAGE_STATE");
            }

            const oldPeriodDuration =
                Date.parse(rawUsage.periodEnd) -
                Date.parse(rawUsage.periodStart);

            const preserveLegacyUsage =
                oldPeriodDuration > QUOTA_PERIOD_MS;

            usage = JSON.parse(JSON.stringify(rawUsage));

            const freshMetrics =
                createEmptyUsageState(planState).metrics;

            for (const metric of Object.keys(freshMetrics)) {
                freshMetrics[metric].usedUnits =
                    preserveLegacyUsage
                        ? rawUsage.metrics[metric].usedUnits
                        : 0;

                freshMetrics[metric].reservedUnits =
                    rawUsage.metrics[metric].reservedUnits;
            }

            usage.periodStart = planState.quotaPeriodStart;
            usage.periodEnd = planState.quotaPeriodEnd;
            usage.metrics = freshMetrics;

        } else {
            if (!isValidUsageState(rawUsage, planState)) {
                throw new Error("INVALID_USAGE_STATE");
            }

            usage = JSON.parse(JSON.stringify(rawUsage));
        }
    }

    usage.attachmentQuota = normalizeAttachmentQuotaState(
        storedAttachmentQuota,
        now
    );

    if (usage.reservations === undefined) {
        if (
            Object.values(usage.metrics).some(
                metric => metric.reservedUnits !== 0
            )
        ) {
            throw new Error("LEGACY_RESERVED_USAGE_UNRECOVERABLE");
        }

        usage.reservations = {};
    }

    if (
        !usage.reservations ||
        typeof usage.reservations !== "object" ||
        Array.isArray(usage.reservations)
    ) {
        throw new Error("INVALID_USAGE_RESERVATIONS");
    }

    const storedTotals = {};

    for (const metric of USAGE_METRICS) {
        storedTotals[metric] = 0;
    }

    for (const [id, reservation] of Object.entries(
        usage.reservations
    )) {
        if (
            !isValidReservationId(id) ||
            !reservation ||
            typeof reservation !== "object" ||
            Array.isArray(reservation) ||
            !USAGE_METRICS.has(reservation.metric) ||
            !Number.isSafeInteger(reservation.units) ||
            reservation.units <= 0 ||
            !["RESERVED", "COMMITTED", "RELEASED"].includes(
                reservation.status
            ) ||
            !Number.isFinite(Date.parse(reservation.createdAt)) ||
            !Number.isFinite(Date.parse(reservation.updatedAt))
        ) {
            throw new Error("INVALID_USAGE_RESERVATION_RECORD");
        }

        if (
            reservation.expiresAt !== undefined &&
            !Number.isFinite(Date.parse(reservation.expiresAt))
        ) {
            throw new Error("INVALID_RESERVATION_EXPIRY");
        }

        if (
            reservation.idempotencyKey !== undefined &&
            reservation.idempotencyKey !== null &&
            (
                typeof reservation.idempotencyKey !== "string" ||
                reservation.idempotencyKey.length > 128
            )
        ) {
            throw new Error("INVALID_IDEMPOTENCY_KEY");
        }

        if (
            reservation.committedUnits !== undefined &&
            (
                !Number.isSafeInteger(reservation.committedUnits) ||
                reservation.committedUnits <= 0 ||
                reservation.committedUnits > reservation.units
            )
        ) {
            throw new Error("INVALID_COMMITTED_USAGE_UNITS");
        }

        if (reservation.status === "RESERVED") {
            storedTotals[reservation.metric] += reservation.units;

            if (
                !Number.isSafeInteger(
                    storedTotals[reservation.metric]
                )
            ) {
                throw new Error("INVALID_RESERVED_USAGE_TOTAL");
            }
        }
    }

    // Detect corrupted totals before expiring abandoned reservations.
    for (const metric of USAGE_METRICS) {
        if (
            usage.metrics[metric].reservedUnits !==
            storedTotals[metric]
        ) {
            throw new Error("USAGE_RESERVATION_TOTAL_MISMATCH");
        }
    }

    const nowIso = now.toISOString();

    for (const [id, reservation] of Object.entries(
        usage.reservations
    )) {
        if (
            reservation.status === "RESERVED" &&
            reservation.expiresAt &&
            Date.parse(reservation.expiresAt) <= now.getTime()
        ) {
            reservation.status = "RELEASED";
            reservation.releaseReason = "EXPIRED";
            reservation.updatedAt = nowIso;
        }

        if (
            reservation.status !== "RESERVED" &&
            now.getTime() - Date.parse(reservation.updatedAt) >
                USAGE_TERMINAL_RETENTION_MS
        ) {
            delete usage.reservations[id];
        }
    }

    const activeTotals = {};

    for (const metric of USAGE_METRICS) {
        activeTotals[metric] = 0;
    }

    for (const reservation of Object.values(usage.reservations)) {
        if (reservation.status === "RESERVED") {
            activeTotals[reservation.metric] += reservation.units;
        }
    }

    for (const metric of USAGE_METRICS) {
        usage.metrics[metric].reservedUnits = activeTotals[metric];
    }

    return usage;
}

async function withLocalUsageState(
    usersDirectory,
    userId,
    now,
    callback
) {
    validateUserId(userId);

    if (
        typeof usersDirectory !== "string" ||
        !usersDirectory.trim()
    ) {
        throw new Error("INVALID_USERS_DIRECTORY");
    }

    const usersRoot = path.resolve(usersDirectory);
    const userDirectory = path.join(usersRoot, userId);

    if (path.dirname(userDirectory) !== usersRoot) {
        throw new Error("INVALID_USER_DIRECTORY");
    }

    // The shared lock requires the user directory to exist.
    fs.mkdirSync(userDirectory, {
        recursive: true
    });

    // Serialize initialization and usage writes across processes.
    return withLocalUserStorageLock(
        {
            usersDirectory: usersRoot,
            userId,
            key: "usage-init"
        },
        async () => {
            const paths = ensureLocalUsagePaths(
                usersRoot,
                userId,
                now
            );

            const release = await lockfile.lock(
                paths.usagePath,
                USAGE_LOCK_OPTIONS
            );

            try {
                let plan = readUsageFile(paths.planPath);

                plan = refreshLocalUsagePlan(
                    plan,
                    paths.planPath,
                    now
                );

                const planState = buildUsagePlanState(plan, now);

                const usage = normalizeUsageState(
                    readUsageFile(paths.usagePath),
                    planState,
                    now
                );

                const result = callback(planState, usage, now);

                writeUsageFileAtomic(paths.usagePath, usage);

                return result;

            } finally {
                await release();
            }
        }
    );
}

async function withNeonUsageState(dbPool, userId, now, callback, transactionClient = null) {
    validateUserId(userId);

    if (!dbPool || typeof dbPool.connect !== "function") {
        throw new Error("DATABASE_NOT_AVAILABLE");
    }

    if (
        transactionClient !== null &&
        (!transactionClient || typeof transactionClient.query !== "function")
    ) {
        throw new Error("INVALID_NEON_USAGE_TRANSACTION_CLIENT");
    }

    // Ensure the plan exists and expired plans are processed.
    await ensureNeonPlanForUser(dbPool, userId, now, transactionClient);

    const ownsClient = transactionClient === null;
    const client = ownsClient ? await dbPool.connect() : transactionClient;
    let transactionStarted = false;

    try {
        if (ownsClient) {
            await client.query("BEGIN");
            transactionStarted = true;
        }

        // This row lock serializes every reservation operation
        // for this user, including when usage.json does not exist.
        const planResult = await client.query(
            `SELECT
                user_id,
                plan_code,
                status,
                quota_reset_policy,
                started_at,
                expires_at,
                quota_period_start,
                quota_period_end,
                cancel_at_period_end,
                billing_provider,
                external_subscription_id
             FROM public.zenix_user_plans
             WHERE user_id = $1
             FOR UPDATE`,
            [userId]
        );

        if (planResult.rows.length !== 1) {
            throw new Error("USER_PLAN_NOT_FOUND");
        }

        const plan = normalizeDatabasePlan(planResult.rows[0]);
        const planState = buildUsagePlanState(plan, now);

        const usageResult = await client.query(
            `SELECT content
             FROM public.zenix_user_files
             WHERE user_id = $1
               AND relative_path = 'usage.json'
             FOR UPDATE`,
            [userId]
        );

        const rawUsage = usageResult.rowCount === 1
            ? usageResult.rows[0].content
            : null;

        const usage = normalizeUsageState(
            rawUsage,
            planState,
            now
        );

        const result = callback(planState, usage, now);

        await client.query(
            `INSERT INTO public.zenix_user_files
                (user_id, relative_path, content, updated_at)
             VALUES ($1, 'usage.json', $2::jsonb, NOW())
             ON CONFLICT (user_id, relative_path)
             DO UPDATE SET
                content = EXCLUDED.content,
                updated_at = NOW()`,
            [userId, JSON.stringify(usage)]
        );

        if (ownsClient) {
            await client.query("COMMIT");
            transactionStarted = false;
        }

        return result;

    } catch (error) {
        if (ownsClient && transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "USAGE TRANSACTION ROLLBACK ERROR:",
                    rollbackError.message
                );
            }
        }

        throw error;

    } finally {
        if (ownsClient) {
            client.release();
        }
    }
}

async function withUsageState(options, callback) {
    if (
        !options ||
        typeof options !== "object" ||
        typeof callback !== "function"
    ) {
        throw new Error("INVALID_USAGE_OPERATION");
    }

    validateUserId(options.userId);

    const now = options.now === undefined
        ? new Date()
        : options.now;

    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new Error("INVALID_USAGE_DATE");
    }

    const mode = options.storageMode ||
        (options.dbPool ? "neon" : "local");

    if (mode === "neon") {
        return withNeonUsageState(
            options.dbPool,
            options.userId,
            now,
            callback,
            options.transactionClient || null
        );
    }

    if (mode === "local") {
        return withLocalUsageState(
            options.usersDirectory,
            options.userId,
            now,
            callback
        );
    }

    throw new Error("INVALID_USAGE_STORAGE_MODE");
}

async function reserveUsage(options) {
    if (!options || typeof options !== "object") {
        throw new Error("INVALID_USAGE_OPERATION");
    }

    const metric = options.metric;
    const units = options.units === undefined ? 1 : options.units;
    const idempotencyKey = options.idempotencyKey;

    if (
        !USAGE_METRICS.has(metric) ||
        !Number.isSafeInteger(units) ||
        units <= 0
    ) {
        throw new Error("INVALID_USAGE_REQUEST");
    }

    if (
        idempotencyKey !== undefined &&
        (
            typeof idempotencyKey !== "string" ||
            !idempotencyKey.trim() ||
            idempotencyKey.length > 128
        )
    ) {
        throw new Error("INVALID_IDEMPOTENCY_KEY");
    }

    return withUsageState(options, (planState, usage, now) => {
        const limitInfo = getMetricLimitForUsage(
            options,
            planState.planCode,
            metric,
            now,
            usage
        );

        if (
            !limitInfo.configured ||
            !Number.isSafeInteger(limitInfo.limit) ||
            limitInfo.limit < 0
        ) {
            throw new Error("USAGE_LIMIT_NOT_CONFIGURED");
        }

        // Repeated requests with the same key cannot reserve twice.
        if (idempotencyKey !== undefined) {
            for (const [existingId, existing] of Object.entries(
                usage.reservations
            )) {
                if (existing.idempotencyKey === idempotencyKey) {
                    if (
                        existing.metric !== metric ||
                        existing.units !== units
                    ) {
                        throw new Error("IDEMPOTENCY_KEY_CONFLICT");
                    }

                    return {
                        reservationId: existingId,
                        metric,
                        units,
                        planCode: existing.planCode,
                        limit: limitInfo.limit,
                        status: existing.status,
                        reused: true
                    };
                }
            }
        }

        const metricState = usage.metrics[metric];

        const currentTotal = limitInfo.testerUsage
            ? limitInfo.testerUsage.totalUnits
            : metricState.usedUnits + metricState.reservedUnits;
        const nextTotal = currentTotal + units;

        if (!Number.isSafeInteger(nextTotal)) {
            throw new Error("USAGE_TOTAL_OVERFLOW");
        }

        if (nextTotal > limitInfo.limit) {
            throw createUsageLimitExceededError(planState, limitInfo);
        }

        const reservationId = crypto.randomUUID();
        const nowIso = now.toISOString();

        metricState.reservedUnits += units;

        usage.reservations[reservationId] = {
            metric,
            units,
            status: "RESERVED",
            planCode: planState.planCode,
            idempotencyKey: idempotencyKey ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
            expiresAt: getUsageReservationExpiresAt(options, metric, now)
        };

        return {
            reservationId,
            metric,
            units,
            planCode: planState.planCode,
            limit: limitInfo.limit,
            remaining: limitInfo.limit - nextTotal,
            status: "RESERVED",
            reused: false
        };
    });
}

async function commitUsage(options) {
    if (
        !options ||
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_USAGE_RESERVATION_ID");
    }

    const requestedUnits = options.actualUnits;

    if (
        requestedUnits !== undefined &&
        (
            !Number.isSafeInteger(requestedUnits) ||
            requestedUnits <= 0
        )
    ) {
        throw new Error("INVALID_ACTUAL_USAGE_UNITS");
    }

    return withUsageState(options, (planState, usage, now) => {
        const reservation =
            usage.reservations[options.reservationId];

        if (!reservation) {
            throw new Error("USAGE_RESERVATION_NOT_FOUND");
        }

        if (reservation.status === "COMMITTED") {
            if (
                requestedUnits !== undefined &&
                requestedUnits !== reservation.committedUnits
            ) {
                throw new Error("USAGE_COMMIT_IDEMPOTENCY_CONFLICT");
            }

            return {
                committed: false,
                reason: "ALREADY_COMMITTED",
                reservationId: options.reservationId
            };
        }

        if (reservation.status === "RELEASED") {
            if (reservation.releaseReason === "EXPIRED") {
                throw new Error("USAGE_RESERVATION_EXPIRED");
            }

            throw new Error("USAGE_RESERVATION_ALREADY_RELEASED");
        }

        const actualUnits = requestedUnits === undefined
            ? reservation.units
            : requestedUnits;

        if (actualUnits > reservation.units) {
            throw new Error("ACTUAL_USAGE_EXCEEDS_RESERVATION");
        }

        const metricState = usage.metrics[reservation.metric];

        if (
            metricState.reservedUnits < reservation.units ||
            !Number.isSafeInteger(
                metricState.usedUnits + actualUnits
            )
        ) {
            throw new Error("USAGE_COMMIT_STATE_INVALID");
        }

        metricState.reservedUnits -= reservation.units;
        metricState.usedUnits += actualUnits;

        reservation.status = "COMMITTED";
        reservation.committedUnits = actualUnits;
        reservation.updatedAt = now.toISOString();

        return {
            committed: true,
            reservationId: options.reservationId,
            metric: reservation.metric,
            units: actualUnits
        };
    });
}

async function releaseUsage(options) {
    if (
        !options ||
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_USAGE_RESERVATION_ID");
    }

    return withUsageState(options, (planState, usage, now) => {
        const reservation =
            usage.reservations[options.reservationId];

        if (!reservation) {
            throw new Error("USAGE_RESERVATION_NOT_FOUND");
        }

        if (reservation.status === "RELEASED") {
            return {
                released: false,
                reason: "ALREADY_RELEASED",
                reservationId: options.reservationId
            };
        }

        if (reservation.status === "COMMITTED") {
            return {
                released: false,
                reason: "ALREADY_COMMITTED",
                reservationId: options.reservationId
            };
        }

        const metricState = usage.metrics[reservation.metric];

        if (metricState.reservedUnits < reservation.units) {
            throw new Error("USAGE_RELEASE_STATE_INVALID");
        }

        metricState.reservedUnits -= reservation.units;

        reservation.status = "RELEASED";
        reservation.updatedAt = now.toISOString();

        return {
            released: true,
            reservationId: options.reservationId,
            metric: reservation.metric,
            units: reservation.units
        };
    });
}

// ==========================================
async function reserveUsageBatch(options) {
    if (!options || typeof options !== "object") {
        throw new Error("INVALID_USAGE_BATCH_REQUEST");
    }

    const requests = options.reservations;
    const batchKey = options.idempotencyKey;

    if (
        !Array.isArray(requests) ||
        requests.length < 1 ||
        requests.length > 10 ||
        typeof batchKey !== "string" ||
        !batchKey.trim() ||
        batchKey.length > 96
    ) {
        throw new Error("INVALID_USAGE_BATCH_REQUEST");
    }

    const seenMetrics = new Set();

    const normalized = requests.map(item => {
        if (
            !item ||
            typeof item !== "object" ||
            Array.isArray(item) ||
            !USAGE_METRICS.has(item.metric) ||
            !Number.isSafeInteger(item.units) ||
            item.units <= 0 ||
            seenMetrics.has(item.metric)
        ) {
            throw new Error("INVALID_USAGE_BATCH_ITEM");
        }

        seenMetrics.add(item.metric);

        return {
            metric: item.metric,
            units: item.units,
            idempotencyKey: batchKey + ":" + item.metric
        };
    });

    return withUsageState(options, (planState, usage, now) => {
        const existingRecords = normalized.map(item => {
            const matches = Object.entries(
                usage.reservations
            ).filter(([, reservation]) =>
                reservation.idempotencyKey === item.idempotencyKey
            );

            if (matches.length > 1) {
                throw new Error(
                    "USAGE_BATCH_IDEMPOTENCY_CONFLICT"
                );
            }

            return matches[0] || null;
        });

        const existingCount = existingRecords.filter(Boolean).length;

        if (existingCount > 0) {
            if (existingCount !== normalized.length) {
                throw new Error(
                    "USAGE_BATCH_IDEMPOTENCY_CONFLICT"
                );
            }

            const reused = existingRecords.map(
                ([reservationId, existing], index) => {
                    const requested = normalized[index];

                    if (
                        existing.metric !== requested.metric ||
                        existing.units !== requested.units
                    ) {
                        throw new Error(
                            "USAGE_BATCH_IDEMPOTENCY_CONFLICT"
                        );
                    }

                    return {
                        reservationId,
                        metric: existing.metric,
                        units: existing.units,
                        planCode: existing.planCode,
                        status: existing.status,
                        reused: true
                    };
                }
            );

            return {
                reservations: reused,
                reused: true
            };
        }

        const planned = normalized.map(item => {
            const limitInfo = getMetricLimitForUsage(
                options,
                planState.planCode,
                item.metric,
                now,
                usage
            );

            if (
                !limitInfo.configured ||
                !Number.isSafeInteger(limitInfo.limit) ||
                limitInfo.limit < 0
            ) {
                throw new Error(
                    "USAGE_LIMIT_NOT_CONFIGURED"
                );
            }

            const metricState = usage.metrics[item.metric];

            if (!metricState) {
                throw new Error(
                    "USAGE_METRIC_STATE_MISSING"
                );
            }

            const currentTotal = limitInfo.testerUsage
                ? limitInfo.testerUsage.totalUnits
                : metricState.usedUnits + metricState.reservedUnits;
            const nextTotal = currentTotal + item.units;

            if (!Number.isSafeInteger(nextTotal)) {
                throw new Error("USAGE_TOTAL_OVERFLOW");
            }

            if (nextTotal > limitInfo.limit) {
                throw createUsageLimitExceededError(planState, limitInfo);
            }

            return {
                ...item,
                metricState,
                limit: limitInfo.limit,
                nextTotal,
                reservationId: crypto.randomUUID()
            };
        });

        const nowIso = now.toISOString();

        // All limits are checked before modifying either metric.
        for (const item of planned) {
            item.metricState.reservedUnits += item.units;

            usage.reservations[item.reservationId] = {
                metric: item.metric,
                units: item.units,
                status: "RESERVED",
                planCode: planState.planCode,
                idempotencyKey: item.idempotencyKey,
                createdAt: nowIso,
                updatedAt: nowIso,
                expiresAt: getUsageReservationExpiresAt(options, item.metric, now)
            };
        }

        return {
            reservations: planned.map(item => ({
                reservationId: item.reservationId,
                metric: item.metric,
                units: item.units,
                planCode: planState.planCode,
                limit: item.limit,
                remaining: item.limit - item.nextTotal,
                status: "RESERVED",
                reused: false
            })),
            reused: false
        };
    });
}

async function commitUsageBatch(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !Array.isArray(options.reservationIds) ||
        options.reservationIds.length < 1 ||
        options.reservationIds.length > 10
    ) {
        throw new Error(
            "INVALID_USAGE_BATCH_RESERVATION_IDS"
        );
    }

    const ids = options.reservationIds;

    if (
        new Set(ids).size !== ids.length ||
        ids.some(id => !isValidReservationId(id))
    ) {
        throw new Error(
            "INVALID_USAGE_BATCH_RESERVATION_IDS"
        );
    }

    return withUsageState(options, (planState, usage, now) => {
        const reservations = ids.map(id => {
            const reservation = usage.reservations[id];

            if (!reservation) {
                throw new Error(
                    "USAGE_RESERVATION_NOT_FOUND"
                );
            }

            return reservation;
        });

        const metrics = new Set(
            reservations.map(item => item.metric)
        );

        if (metrics.size !== reservations.length) {
            throw new Error(
                "USAGE_BATCH_DUPLICATE_METRIC"
            );
        }

        const statuses = new Set(
            reservations.map(item => item.status)
        );

        if (statuses.size !== 1) {
            throw new Error(
                "USAGE_BATCH_COMMIT_STATE_INVALID"
            );
        }

        const status = reservations[0].status;

        if (status === "COMMITTED") {
            return {
                committed: false,
                reason: "ALREADY_COMMITTED",
                reservationIds: ids
            };
        }

        if (status === "RELEASED") {
            if (
                reservations.some(
                    item => item.releaseReason === "EXPIRED"
                )
            ) {
                throw new Error("USAGE_RESERVATION_EXPIRED");
            }

            throw new Error(
                "USAGE_RESERVATION_ALREADY_RELEASED"
            );
        }

        if (status !== "RESERVED") {
            throw new Error(
                "USAGE_BATCH_COMMIT_STATE_INVALID"
            );
        }

        const updates = reservations.map(reservation => {
            const metricState = usage.metrics[reservation.metric];

            if (
                !metricState ||
                metricState.reservedUnits < reservation.units ||
                !Number.isSafeInteger(
                    metricState.usedUnits + reservation.units
                )
            ) {
                throw new Error(
                    "USAGE_BATCH_COMMIT_STATE_INVALID"
                );
            }

            return {
                reservation,
                metricState
            };
        });

        const nowIso = now.toISOString();

        // Validate every metric before committing any metric.
        for (const update of updates) {
            update.metricState.reservedUnits -=
                update.reservation.units;

            update.metricState.usedUnits +=
                update.reservation.units;

            update.reservation.status = "COMMITTED";
            update.reservation.committedUnits =
                update.reservation.units;

            update.reservation.updatedAt = nowIso;
        }

        return {
            committed: true,
            reservations: updates.map(update => ({
                metric: update.reservation.metric,
                units: update.reservation.committedUnits
            }))
        };
    });
}

async function releaseUsageBatch(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !Array.isArray(options.reservationIds) ||
        options.reservationIds.length < 1 ||
        options.reservationIds.length > 10
    ) {
        throw new Error(
            "INVALID_USAGE_BATCH_RESERVATION_IDS"
        );
    }

    const ids = options.reservationIds;

    if (
        new Set(ids).size !== ids.length ||
        ids.some(id => !isValidReservationId(id))
    ) {
        throw new Error(
            "INVALID_USAGE_BATCH_RESERVATION_IDS"
        );
    }

    return withUsageState(options, (planState, usage, now) => {
        const reservations = ids.map(id => {
            const reservation = usage.reservations[id];

            if (!reservation) {
                throw new Error(
                    "USAGE_RESERVATION_NOT_FOUND"
                );
            }

            return reservation;
        });

        const metrics = new Set(
            reservations.map(item => item.metric)
        );

        if (metrics.size !== reservations.length) {
            throw new Error(
                "USAGE_BATCH_DUPLICATE_METRIC"
            );
        }

        const statuses = new Set(
            reservations.map(item => item.status)
        );

        if (statuses.size !== 1) {
            throw new Error(
                "USAGE_BATCH_RELEASE_STATE_INVALID"
            );
        }

        const status = reservations[0].status;

        if (status === "RELEASED") {
            return {
                released: false,
                reason: reservations.some(
                    item => item.releaseReason === "EXPIRED"
                )
                    ? "EXPIRED"
                    : "ALREADY_RELEASED",
                reservationIds: ids
            };
        }

        if (status === "COMMITTED") {
            return {
                released: false,
                reason: "ALREADY_COMMITTED",
                reservationIds: ids
            };
        }

        if (status !== "RESERVED") {
            throw new Error(
                "USAGE_BATCH_RELEASE_STATE_INVALID"
            );
        }

        const updates = reservations.map(reservation => {
            const metricState = usage.metrics[reservation.metric];

            if (
                !metricState ||
                metricState.reservedUnits < reservation.units
            ) {
                throw new Error(
                    "USAGE_BATCH_RELEASE_STATE_INVALID"
                );
            }

            return {
                reservation,
                metricState
            };
        });

        const nowIso = now.toISOString();

        // Validate every metric before releasing any metric.
        for (const update of updates) {
            update.metricState.reservedUnits -=
                update.reservation.units;

            update.reservation.status = "RELEASED";
            update.reservation.updatedAt = nowIso;
        }

        return {
            released: true,
            reservationIds: ids
        };
    });
}

async function reserveAttachmentQuota(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !Number.isSafeInteger(options.units) ||
        options.units < 1 ||
        options.units > 1000
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_REQUEST");
    }

    if (
        options.reservationId !== undefined &&
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_RESERVATION_ID");
    }
    const outcome = await withUsageState(
        options,
        (planState, usage, now) => {
            const definition = getPlanDefinition(planState.planCode);
            const limit = definition?.attachments?.dailyFiles;

            if (!Number.isSafeInteger(limit) || limit < 1) {
                throw new Error("ATTACHMENT_DAILY_LIMIT_NOT_CONFIGURED");
            }

            const quota = usage.attachmentQuota;
            const nowIso = now.toISOString();

            if (options.reservationId !== undefined) {
                const existing =
                    quota.reservations[options.reservationId];

                if (existing) {
                    if (
                        existing.status !== "RESERVED" ||
                        existing.units !== options.units ||
                        existing.planCode !== planState.planCode
                    ) {
                        throw new Error(
                            "ATTACHMENT_QUOTA_RESERVATION_ID_CONFLICT"
                        );
                    }

                    return {
                        allowed: true,
                        reservationId: options.reservationId,
                        limit,
                        remaining:
                            limit -
                            quota.usedFiles -
                            quota.reservedFiles,
                        reused: true
                    };
                }
            }
            if (quota.blockedUntil) {
                if (Date.parse(quota.blockedUntil) > now.getTime()) {
                    return {
                        allowed: false,
                        error: "ATTACHMENT_DAILY_LIMIT_EXCEEDED",
                        status: 429,
                        retryAt: quota.blockedUntil
                    };
                }

                if (quota.reservedFiles > 0) {
                    return {
                        allowed: false,
                        error: "ATTACHMENT_DAILY_LIMIT_IN_PROGRESS",
                        status: 409
                    };
                }

                quota.usedFiles = 0;
                quota.reservedFiles = 0;
                quota.blockedUntil = null;
                quota.cycleStartedAt = nowIso;
            }

            if (quota.usedFiles >= limit) {
                if (quota.reservedFiles > 0) {
                    return {
                        allowed: false,
                        error: "ATTACHMENT_DAILY_LIMIT_IN_PROGRESS",
                        status: 409
                    };
                }

                quota.blockedUntil = new Date(
                    now.getTime() + ATTACHMENT_QUOTA_WINDOW_MS
                ).toISOString();

                return {
                    allowed: false,
                    error: "ATTACHMENT_DAILY_LIMIT_EXCEEDED",
                    status: 429,
                    retryAt: quota.blockedUntil
                };
            }

            const remaining =
                limit - quota.usedFiles - quota.reservedFiles;

            if (remaining <= 0) {
                return {
                    allowed: false,
                    error: "ATTACHMENT_DAILY_LIMIT_IN_PROGRESS",
                    status: 409
                };
            }

            if (options.units > remaining) {
                return {
                    allowed: false,
                    error: "ATTACHMENT_DAILY_LIMIT_BATCH_TOO_LARGE",
                    status: 429,
                    remainingFiles: remaining
                };
            }

            const reservationId =
                options.reservationId ?? crypto.randomUUID();

            if (
                Object.prototype.hasOwnProperty.call(
                    quota.reservations,
                    reservationId
                )
            ) {
                throw new Error(
                    "ATTACHMENT_QUOTA_RESERVATION_ID_CONFLICT"
                );
            }

            quota.reservedFiles += options.units;

            quota.reservations[reservationId] = {
                units: options.units,
                status: "RESERVED",
                planCode: planState.planCode,
                createdAt: nowIso,
                updatedAt: nowIso,
                expiresAt: new Date(
                    now.getTime() + ATTACHMENT_QUOTA_RESERVATION_TTL_MS
                ).toISOString()
            };

            return {
                allowed: true,
                reservationId,
                limit,
                remaining: remaining - options.units,
                reused: false
            };
        }
    );

    if (!outcome.allowed) {
        const error = new Error(outcome.error);
        error.status = outcome.status;
        if (outcome.retryAt) error.retryAt = outcome.retryAt;
        if (Number.isSafeInteger(outcome.remainingFiles)) {
            error.remainingFiles = outcome.remainingFiles;
        }
        throw error;
    }

    return outcome;
}

async function commitAttachmentQuota(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_RESERVATION_ID");
    }

    return withUsageState(options, (planState, usage, now) => {
        const quota = usage.attachmentQuota;
        const reservation = quota.reservations[options.reservationId];

        if (!reservation) {
            throw new Error("ATTACHMENT_QUOTA_RESERVATION_NOT_FOUND");
        }

        if (reservation.status === "COMMITTED") {
            return {
                committed: false,
                reason: "ALREADY_COMMITTED",
                reservationId: options.reservationId
            };
        }

        if (reservation.status !== "RESERVED") {
            throw new Error("ATTACHMENT_QUOTA_RESERVATION_NOT_ACTIVE");
        }

        if (
            Date.parse(reservation.expiresAt) <= now.getTime() ||
            quota.reservedFiles < reservation.units
        ) {
            throw new Error("ATTACHMENT_QUOTA_RESERVATION_EXPIRED");
        }

        const definition = getPlanDefinition(planState.planCode);
        const limit = definition?.attachments?.dailyFiles;

        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new Error("ATTACHMENT_DAILY_LIMIT_NOT_CONFIGURED");
        }

        quota.reservedFiles -= reservation.units;
        quota.usedFiles += reservation.units;

        if (!Number.isSafeInteger(quota.usedFiles)) {
            throw new Error("ATTACHMENT_QUOTA_USED_OVERFLOW");
        }

        reservation.status = "COMMITTED";
        reservation.committedAt = now.toISOString();
        reservation.updatedAt = now.toISOString();

        if (
            quota.usedFiles >= limit &&
            quota.reservedFiles === 0
        ) {
            quota.blockedUntil = new Date(
                now.getTime() + ATTACHMENT_QUOTA_WINDOW_MS
            ).toISOString();
        }

        return {
            committed: true,
            reservationId: options.reservationId,
            units: reservation.units,
            usedFiles: quota.usedFiles,
            limit,
            blockedUntil: quota.blockedUntil
        };
    });
}

async function releaseAttachmentQuota(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_RESERVATION_ID");
    }

    return withUsageState(options, (planState, usage, now) => {
        const quota = usage.attachmentQuota;
        const reservation = quota.reservations[options.reservationId];

        if (!reservation) {
            throw new Error("ATTACHMENT_QUOTA_RESERVATION_NOT_FOUND");
        }

        if (
            reservation.status === "RELEASED" ||
            reservation.status === "REVERSED"
        ) {
            return {
                released: false,
                reason: "ALREADY_RELEASED",
                reservationId: options.reservationId
            };
        }

        if (reservation.status === "COMMITTED") {
            return {
                released: false,
                reason: "ALREADY_COMMITTED",
                reservationId: options.reservationId
            };
        }

        if (quota.reservedFiles < reservation.units) {
            throw new Error("ATTACHMENT_QUOTA_RELEASE_STATE_INVALID");
        }

        quota.reservedFiles -= reservation.units;
        reservation.status = "RELEASED";
        reservation.updatedAt = now.toISOString();

        return {
            released: true,
            reservationId: options.reservationId,
            units: reservation.units
        };
    });
}

async function rollbackAttachmentQuotaCommit(options) {
    if (
        !options ||
        typeof options !== "object" ||
        !isValidReservationId(options.reservationId)
    ) {
        throw new Error("INVALID_ATTACHMENT_QUOTA_RESERVATION_ID");
    }

    return withUsageState(options, (planState, usage, now) => {
        const quota = usage.attachmentQuota;
        const reservation = quota.reservations[options.reservationId];

        if (!reservation) {
            throw new Error("ATTACHMENT_QUOTA_RESERVATION_NOT_FOUND");
        }

        if (reservation.status === "REVERSED") {
            return {
                rolledBack: false,
                reason: "ALREADY_REVERSED",
                reservationId: options.reservationId
            };
        }

        if (reservation.status !== "COMMITTED") {
            throw new Error("ATTACHMENT_QUOTA_COMMIT_NOT_FOUND");
        }

        const belongsToCurrentCycle =
            Date.parse(reservation.createdAt) >=
            Date.parse(quota.cycleStartedAt);

        if (belongsToCurrentCycle) {
            if (quota.usedFiles < reservation.units) {
                throw new Error("ATTACHMENT_QUOTA_ROLLBACK_STATE_INVALID");
            }
            quota.usedFiles -= reservation.units;
        }

        reservation.status = "REVERSED";
        reservation.updatedAt = now.toISOString();

        const definition = getPlanDefinition(planState.planCode);
        const limit = definition?.attachments?.dailyFiles;

        if (
            quota.blockedUntil &&
            Number.isSafeInteger(limit) &&
            quota.usedFiles + quota.reservedFiles < limit
        ) {
            quota.blockedUntil = null;
        }

        return {
            rolledBack: true,
            reservationId: options.reservationId
        };
    });
}
async function getUsageSnapshot(options) {
    return withUsageState(
        options,
        (planState, usage, now) => {
            const snapshot = getPlanSnapshot(planState, usage, now);
            const storageMode = options.storageMode ||
                (options.dbPool ? "neon" : "local");
            const testerAccess = getLocalTesterAccess({
                userId: options.userId,
                storageMode,
                environment: process.env.ZENIX_ENVIRONMENT,
                now
            });

            return applyLocalTesterSnapshot(snapshot, testerAccess);
        }
    );
}
// END ZENIX ATOMIC USAGE RESERVATIONS
// ==========================================

module.exports = {
    getPlanEntitlements,
    getMetricLimit,
    getPlanSnapshot,
    ensureLocalPlanForUser,
    createNeonFreePlanInTransaction,
    ensureNeonPlanForUser,
    expireNeonPaidPlanInTransaction,
    activateNeonPaidPlanInTransaction,
    cancelNeonProPlan,
    getUsageSnapshot,
    reserveAttachmentQuota,
    commitAttachmentQuota,
    releaseAttachmentQuota,
    rollbackAttachmentQuotaCommit,
    reserveUsage,
    commitUsage,
    releaseUsage,
    reserveUsageBatch,
    commitUsageBatch,
    releaseUsageBatch
};