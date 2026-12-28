"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const {
    DEFAULT_PLAN_CODE,
    getPlanDefinition
} = require("./plan-config");

const USER_ID_PATTERN = /^USER_\d{3,}$/;

const QUOTA_PERIOD_MS = 24 * 60 * 60 * 1000;

const LEGACY_QUOTA_RESET_POLICIES = Object.freeze({
    FREE: "CALENDAR_MONTH",
    PRO: "BILLING_PERIOD",
    ULTRA: "ROLLING_30_DAYS"
});

const PLAN_METRICS = Object.freeze([
    "image_analysis",
    "image_generation",
    "image_editing",
    "document_analysis",
    "video_analysis",
    "video_generation",
    "video_duration_seconds"
]);

function addUtcMonthsClamped(date, months) {
    const targetMonth =
        date.getUTCMonth() + months;

    const firstDay = new Date(Date.UTC(
        date.getUTCFullYear(),
        targetMonth,
        1
    ));

    const lastDay = new Date(Date.UTC(
        firstDay.getUTCFullYear(),
        firstDay.getUTCMonth() + 1,
        0
    )).getUTCDate();

    return new Date(Date.UTC(
        firstDay.getUTCFullYear(),
        firstDay.getUTCMonth(),
        Math.min(date.getUTCDate(), lastDay),
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        date.getUTCMilliseconds()
    ));
}

function getPlanPeriod(planCode, now = new Date()) {
    const definition = getPlanDefinition(planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new Error("INVALID_PLAN_DATE");
    }

    let start;
    let end;

    switch (definition.quotaResetPolicy) {
        case "CALENDAR_MONTH":
            start = new Date(Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                1
            ));

            end = new Date(Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth() + 1,
                1
            ));
            break;

        case "BILLING_PERIOD":
            start = new Date(now.getTime());
            end = addUtcMonthsClamped(start, 1);
            break;

        case "ROLLING_30_DAYS":
            start = new Date(now.getTime());
            end = new Date(
                start.getTime() + 30 * 24 * 60 * 60 * 1000
            );
            break;

        case "ROLLING_24_HOURS":
            start = new Date(now.getTime());
            end = new Date(start.getTime() + QUOTA_PERIOD_MS);
            break;

        default:
            throw new Error("UNSUPPORTED_QUOTA_RESET_POLICY");
    }

    return {
        periodStart: start.toISOString(),
        periodEnd: end.toISOString()
    };
}

function getPlanSubscriptionExpiry(planCode, definition, now) {
    if (planCode === "FREE") {
        return null;
    }

    if (definition.billing.duration === "MONTH") {
        return addUtcMonthsClamped(now, 1).toISOString();
    }

    if (definition.billing.duration === "30_DAYS") {
        return new Date(
            now.getTime() + 30 * 24 * 60 * 60 * 1000
        ).toISOString();
    }

    throw new Error("UNSUPPORTED_PLAN_BILLING_DURATION");
}

function createDefaultPlanState(
    planCode = DEFAULT_PLAN_CODE,
    now = new Date()
) {
    const definition = getPlanDefinition(planCode);

    if (!definition) {
        throw new Error("INVALID_PLAN_CODE");
    }

    const period = getPlanPeriod(planCode, now);

    return {
        schemaVersion: 1,
        planCode,
        status: "ACTIVE",
        quotaResetPolicy: definition.quotaResetPolicy,
        startedAt: now.toISOString(),
        expiresAt: getPlanSubscriptionExpiry(
            planCode,
            definition,
            now
        ),
        quotaPeriodStart: period.periodStart,
        quotaPeriodEnd: period.periodEnd,
        cancelAtPeriodEnd: false
    };
}

function createEmptyUsageState(planState) {
    if (!isValidPlanState(planState)) {
        throw new Error("INVALID_PLAN_STATE");
    }

    const metrics = {};

    for (const metric of PLAN_METRICS) {
        metrics[metric] = {
            usedUnits: 0,
            reservedUnits: 0
        };
    }

    return {
        schemaVersion: 1,
        periodStart: planState.quotaPeriodStart,
        periodEnd: planState.quotaPeriodEnd,
        metrics
    };
}

function isValidPlanState(plan) {
    if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
        return false;
    }

    const definition = getPlanDefinition(plan.planCode);

    return Boolean(
        plan.schemaVersion === 1 &&
        definition &&
        plan.status === "ACTIVE" &&
        (
            plan.quotaResetPolicy === definition.quotaResetPolicy ||
            plan.quotaResetPolicy ===
                LEGACY_QUOTA_RESET_POLICIES[plan.planCode]
        ) &&
        typeof plan.startedAt === "string" &&
        Number.isFinite(Date.parse(plan.startedAt)) &&
        typeof plan.quotaPeriodStart === "string" &&
        Number.isFinite(Date.parse(plan.quotaPeriodStart)) &&
        typeof plan.quotaPeriodEnd === "string" &&
        Number.isFinite(Date.parse(plan.quotaPeriodEnd)) &&
        Date.parse(plan.quotaPeriodEnd) > Date.parse(plan.quotaPeriodStart) &&
        (plan.expiresAt === null ||
            (
                typeof plan.expiresAt === "string" &&
                Number.isFinite(Date.parse(plan.expiresAt))
            )) &&
        typeof plan.cancelAtPeriodEnd === "boolean"
    );
}

function isValidUsageState(usage, planState) {
    if (
        !usage ||
        typeof usage !== "object" ||
        Array.isArray(usage) ||
        usage.schemaVersion !== 1 ||
        usage.periodStart !== planState.quotaPeriodStart ||
        usage.periodEnd !== planState.quotaPeriodEnd ||
        !usage.metrics ||
        typeof usage.metrics !== "object" ||
        Array.isArray(usage.metrics)
    ) {
        return false;
    }

    const storedMetricNames = Object.keys(usage.metrics);

    if (
        storedMetricNames.length !== PLAN_METRICS.length ||
        storedMetricNames.some(
            metric => !PLAN_METRICS.includes(metric)
        )
    ) {
        return false;
    }

    return PLAN_METRICS.every(metric => {
        const value = usage.metrics[metric];

        return Boolean(
            value &&
            typeof value === "object" &&
            Number.isSafeInteger(value.usedUnits) &&
            value.usedUnits >= 0 &&
            Number.isSafeInteger(value.reservedUnits) &&
            value.reservedUnits >= 0
        );
    });
}

function readJson(filePath) {
    try {
        return JSON.parse(
            fs.readFileSync(filePath, "utf8")
        );
    } catch {
        throw new Error("LOCAL_PLAN_STORAGE_READ_FAILED");
    }
}

function writeJsonIfMissing(filePath, value) {
    const directory = path.dirname(filePath);

    const temporaryPath = path.join(
        directory,
        "." + path.basename(filePath) +
            "." + process.pid + "." + crypto.randomUUID() + ".tmp"
    );

    let temporaryFd = null;
    let temporaryCreated = false;
    let operationError = null;

    try {
        temporaryFd = fs.openSync(temporaryPath, "wx");
        temporaryCreated = true;

        fs.writeFileSync(
            temporaryFd,
            JSON.stringify(value, null, 4),
            "utf8"
        );

        fs.fsyncSync(temporaryFd);
        fs.closeSync(temporaryFd);
        temporaryFd = null;

        try {
            fs.linkSync(temporaryPath, filePath);
        } catch (error) {
            if (error.code !== "EEXIST") {
                throw error;
            }
        }

    } catch (error) {
        operationError = error;
    }

    if (temporaryFd !== null) {
        try {
            fs.closeSync(temporaryFd);
        } catch (closeError) {
            if (operationError) {
                operationError.closeError = closeError;
            } else {
                operationError = closeError;
            }
        }
    }

    if (temporaryCreated) {
        try {
            fs.unlinkSync(temporaryPath);
        } catch (cleanupError) {
            if (cleanupError.code !== "ENOENT") {
                if (operationError) {
                    operationError.cleanupError = cleanupError;
                } else {
                    operationError = cleanupError;
                }
            }
        }
    }

    if (operationError) {
        throw operationError;
    }
}

function ensureLocalPlanStorage(
    usersDirectory,
    userId,
    now = new Date()
) {
    if (
        typeof userId !== "string" ||
        !USER_ID_PATTERN.test(userId)
    ) {
        throw new Error("INVALID_USER_ID");
    }

    if (typeof usersDirectory !== "string" || !usersDirectory.trim()) {
        throw new Error("INVALID_USERS_DIRECTORY");
    }

    const absoluteUsersDirectory = path.resolve(usersDirectory);
    const userDirectory = path.join(
        absoluteUsersDirectory,
        userId
    );

    if (path.dirname(userDirectory) !== absoluteUsersDirectory) {
        throw new Error("INVALID_USER_DIRECTORY");
    }

    fs.mkdirSync(userDirectory, {
        recursive: true
    });

    const planPath = path.join(
        userDirectory,
        "plan.json"
    );

    const usagePath = path.join(
        userDirectory,
        "usage.json"
    );

    writeJsonIfMissing(
        planPath,
        createDefaultPlanState(DEFAULT_PLAN_CODE, now)
    );

    const plan = readJson(planPath);

    if (!isValidPlanState(plan)) {
        throw new Error("INVALID_LOCAL_PLAN_FILE");
    }

    writeJsonIfMissing(
        usagePath,
        createEmptyUsageState(plan)
    );

    const usage = readJson(usagePath);

    if (!isValidUsageState(usage, plan)) {
        throw new Error("INVALID_LOCAL_USAGE_FILE");
    }

    return {
        planPath,
        usagePath,
        plan,
        usage
    };
}

module.exports = {
    PLAN_METRICS,
    getPlanPeriod,
    createDefaultPlanState,
    createEmptyUsageState,
    isValidPlanState,
    isValidUsageState,
    ensureLocalPlanStorage
};