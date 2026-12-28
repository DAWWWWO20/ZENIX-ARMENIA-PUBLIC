"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LOCAL_TESTER_USER_ID = "USER_001";
const LOCAL_TESTER_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const LOCAL_TESTER_CONFIG_FILE = path.join(
    __dirname,
    "local-tester-access.json"
);

// These are per rolling 24-hour usage-period limits, not unlimited access.
// Video generation is intentionally not included: the inspected server has
// video analysis support but no video_generation API route.
const LOCAL_TESTER_LIMITS = Object.freeze({
    image_generation: 100,
    video_analysis: 100,
    video_duration_seconds: 60 * 60
});

function getLocalTesterAccess(options = {}) {
    const userId = options.userId;
    const storageMode = options.storageMode;
    const environment = String(
        options.environment === undefined
            ? process.env.ZENIX_ENVIRONMENT || ""
            : options.environment
    ).trim().toLowerCase();
    const now = options.now === undefined ? new Date() : options.now;
    const configPath = options.configPath || LOCAL_TESTER_CONFIG_FILE;

    if (
        userId !== LOCAL_TESTER_USER_ID ||
        storageMode !== "local" ||
        environment !== "local" ||
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime()) ||
        typeof configPath !== "string" ||
        !configPath.trim()
    ) {
        return null;
    }

    let config;

    try {
        config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
        return null;
    }

    if (
        !config ||
        typeof config !== "object" ||
        Array.isArray(config) ||
        config.schemaVersion !== 1 ||
        config.userId !== LOCAL_TESTER_USER_ID ||
        typeof config.activatedAt !== "string" ||
        typeof config.expiresAt !== "string"
    ) {
        return null;
    }

    const activatedAtMs = Date.parse(config.activatedAt);
    const expiresAtMs = Date.parse(config.expiresAt);

    if (
        !Number.isFinite(activatedAtMs) ||
        !Number.isFinite(expiresAtMs) ||
        expiresAtMs - activatedAtMs !== LOCAL_TESTER_DURATION_MS ||
        activatedAtMs > now.getTime() ||
        expiresAtMs <= now.getTime()
    ) {
        return null;
    }

    return Object.freeze({
        userId: LOCAL_TESTER_USER_ID,
        activatedAt: new Date(activatedAtMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
        durationMs: LOCAL_TESTER_DURATION_MS
    });
}

function getLocalTesterMetricLimit(metric) {
    if (
        typeof metric !== "string" ||
        !Object.prototype.hasOwnProperty.call(LOCAL_TESTER_LIMITS, metric)
    ) {
        return null;
    }

    return LOCAL_TESTER_LIMITS[metric];
}

function getLocalTesterImageGenerationUsage(reservations, access) {
    let usedUnits = 0;
    let reservedUnits = 0;

    const activatedAt = Date.parse(access?.activatedAt);
    const expiresAt = Date.parse(access?.expiresAt);

    if (
        !Number.isFinite(activatedAt) ||
        !Number.isFinite(expiresAt) ||
        !reservations ||
        typeof reservations !== "object" ||
        Array.isArray(reservations)
    ) {
        return {
            limit: LOCAL_TESTER_LIMITS.image_generation,
            usedUnits: 0,
            reservedUnits: 0,
            totalUnits: 0,
            remainingUnits: LOCAL_TESTER_LIMITS.image_generation
        };
    }

    for (const reservation of Object.values(reservations)) {
        if (
            !reservation ||
            typeof reservation !== "object" ||
            reservation.metric !== "image_generation"
        ) {
            continue;
        }

        const createdAt = Date.parse(reservation.createdAt);
        if (
            !Number.isFinite(createdAt) ||
            createdAt < activatedAt ||
            createdAt >= expiresAt
        ) {
            continue;
        }

        if (reservation.status === "COMMITTED") {
            const units = Number.isSafeInteger(reservation.committedUnits)
                ? reservation.committedUnits
                : reservation.units;
            if (Number.isSafeInteger(units) && units > 0) {
                usedUnits += units;
            }
        } else if (reservation.status === "RESERVED") {
            if (Number.isSafeInteger(reservation.units) && reservation.units > 0) {
                reservedUnits += reservation.units;
            }
        }
    }

    const totalUnits = usedUnits + reservedUnits;
    if (
        !Number.isSafeInteger(usedUnits) ||
        !Number.isSafeInteger(reservedUnits) ||
        !Number.isSafeInteger(totalUnits)
    ) {
        throw new Error("LOCAL_TESTER_IMAGE_USAGE_TOTAL_INVALID");
    }

    return {
        limit: LOCAL_TESTER_LIMITS.image_generation,
        usedUnits,
        reservedUnits,
        totalUnits,
        remainingUnits: Math.max(
            0,
            LOCAL_TESTER_LIMITS.image_generation - totalUnits
        )
    };
}

function applyLocalTesterSnapshot(snapshot, access) {
    if (!snapshot || typeof snapshot !== "object" || !access) {
        return snapshot;
    }

    return {
        ...snapshot,
        quotas: {
            ...snapshot.quotas,
            imageGeneration: LOCAL_TESTER_LIMITS.image_generation,
            videoAnalysis: LOCAL_TESTER_LIMITS.video_analysis
        },
        attachments: {
            ...snapshot.attachments,
            dailyVideoDurationSeconds:
                LOCAL_TESTER_LIMITS.video_duration_seconds
        },
        localTester: {
            enabled: true,
            userId: access.userId,
            activatedAt: access.activatedAt,
            expiresAt: access.expiresAt,
            imageGeneration: getLocalTesterImageGenerationUsage(
                snapshot.usage?.reservations,
                access
            )
        }
    };
}

module.exports = {
    LOCAL_TESTER_USER_ID,
    LOCAL_TESTER_DURATION_MS,
    LOCAL_TESTER_CONFIG_FILE,
    LOCAL_TESTER_LIMITS,
    getLocalTesterAccess,
    getLocalTesterMetricLimit,
    getLocalTesterImageGenerationUsage,
    applyLocalTesterSnapshot
};
