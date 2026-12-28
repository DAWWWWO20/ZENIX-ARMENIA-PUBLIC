"use strict";

const MB = 1024 * 1024;

const PLAN_DEFINITIONS = Object.freeze({

    FREE: Object.freeze({
        code: "FREE",
        title: "FREE",
        subtitle: "Սկսիր քո AI ճանապարհորդությունը։",
        billing: Object.freeze({
            type: "FREE",
            priceAmd: 0,
            duration: "PERMANENT"
        }),
        aiLevel: "BASIC",
        quotas: Object.freeze({
            imageAnalysis: 30,
            imageGeneration: 2,
            imageEditing: 2,
            documentAnalysis: 10,
            videoAnalysis: 2,
            videoGeneration: 0
        }),
        attachments: Object.freeze({
            perMessage: 5,
            dailyFiles: 5,
            maxFileBytes: 15 * MB,
            maxVideoBytes: 100 * MB,
            maxRequestBytes: 176 * MB, // 100 MB video + 4 x 15 MB files + 16 MB overhead
            maxVideoDurationSeconds: 120,
            dailyVideoDurationSeconds: 300
        }),
        quotaResetPolicy: "ROLLING_24_HOURS"
    }),

    PRO: Object.freeze({
        code: "PRO",
        title: "PRO",
        subtitle: "Ավելի շատ հնարավորություններ։ Ավելի մեծ ազատություն։",
        billing: Object.freeze({
            type: "MONTHLY",
            priceAmd: 2500,
            duration: "MONTH"
        }),
        aiLevel: "ADVANCED",
        quotas: Object.freeze({
            imageAnalysis: 300,
            imageGeneration: 30,
            imageEditing: 30,
            documentAnalysis: 50,
            videoAnalysis: 10,
            videoGeneration: 0
        }),
        attachments: Object.freeze({
            perMessage: 10,
            dailyFiles: 10,
            maxFileBytes: 25 * MB,
            maxVideoBytes: 250 * MB,
            maxRequestBytes: 491 * MB, // 250 MB video + 9 x 25 MB files + 16 MB overhead
            maxVideoDurationSeconds: 600,
            dailyVideoDurationSeconds: 3600
        }),
        quotaResetPolicy: "ROLLING_24_HOURS"
    }),

    ULTRA: Object.freeze({
        code: "ULTRA",
        title: "ULTRA",
        subtitle: "Բացահայտիր ZENIX NOVA-ի առավելագույն հնարավորությունները։",
        billing: Object.freeze({
            type: "FIXED_30_DAYS",
            priceAmd: 5000,
            duration: "30_DAYS"
        }),
        aiLevel: "MAXIMUM",
        quotas: Object.freeze({
            imageAnalysis: 900,
            imageGeneration: 100,
            imageEditing: 100,
            documentAnalysis: 100,
            videoAnalysis: 30,
            videoGeneration: 0
        }),
        attachments: Object.freeze({
            perMessage: 20,
            dailyFiles: 20,
            maxFileBytes: 50 * MB,
            maxVideoBytes: 500 * MB,
            maxRequestBytes: 1466 * MB, // 500 MB video + 19 x 50 MB files + 16 MB overhead
            maxVideoDurationSeconds: 1200,
            dailyVideoDurationSeconds: 240 * 60
        }),
        quotaResetPolicy: "ROLLING_24_HOURS"
    })

});

const DEFAULT_PLAN_CODE = "FREE";

function getPlanDefinition(planCode) {
    if (typeof planCode !== "string") {
        return null;
    }

    if (!Object.prototype.hasOwnProperty.call(
        PLAN_DEFINITIONS,
        planCode
    )) {
        return null;
    }

    return PLAN_DEFINITIONS[planCode];
}

module.exports = {
    PLAN_DEFINITIONS,
    DEFAULT_PLAN_CODE,
    getPlanDefinition
};