"use strict";

const crypto = require("node:crypto");

const USER_ID_PATTERN = /^USER_\d{3,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCK_KEY = "ZENIX:IMAGE:GLOBAL:QUEUE:V1";
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const QUEUE_STATUSES = Object.freeze([
    "QUEUED",
    "CLAIMED",
    "PROVIDER_STARTED",
    "COMPLETED",
    "FAILED",
    "RECOVERY_REQUIRED"
]);

function makeError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function validateIdentity(input) {
    if (
        !input ||
        typeof input !== "object" ||
        typeof input.userId !== "string" ||
        !USER_ID_PATTERN.test(input.userId) ||
        typeof input.chatId !== "string" ||
        !UUID_PATTERN.test(input.chatId) ||
        typeof input.requestId !== "string" ||
        !UUID_PATTERN.test(input.requestId)
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_IDENTITY_INVALID");
    }

    return Object.freeze({
        userId: input.userId,
        chatId: input.chatId.toLowerCase(),
        requestId: input.requestId.toLowerCase()
    });
}

function deriveEncryptionKey(secret) {
    if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
        throw makeError("IMAGE_GLOBAL_QUEUE_ENCRYPTION_SECRET_REQUIRED");
    }

    return Buffer.from(crypto.hkdfSync(
        "sha256",
        Buffer.from(secret, "utf8"),
        Buffer.from("ZENIX_IMAGE_GLOBAL_QUEUE_V1", "utf8"),
        Buffer.from("PROMPT_ENCRYPTION_KEY", "utf8"),
        32
    ));
}

function hashPrompt(prompt) {
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROMPT_INVALID");
    }
    return crypto.createHash("sha256")
        .update(prompt.normalize("NFC").trim(), "utf8")
        .digest("hex");
}

function encryptPrompt(prompt, key) {
    if (
        typeof prompt !== "string" ||
        !prompt.trim() ||
        prompt.length > 4000 ||
        !Buffer.isBuffer(key) ||
        key.length !== 32
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROMPT_INVALID");
    }

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([
        cipher.update(prompt.normalize("NFC"), "utf8"),
        cipher.final()
    ]);

    return Object.freeze({
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64")
    });
}

function decryptPrompt(encrypted, key) {
    if (
        !encrypted ||
        typeof encrypted !== "object" ||
        typeof encrypted.ciphertext !== "string" ||
        typeof encrypted.iv !== "string" ||
        typeof encrypted.tag !== "string" ||
        !Buffer.isBuffer(key) ||
        key.length !== 32
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_CIPHERTEXT_INVALID");
    }

    try {
        const decipher = crypto.createDecipheriv(
            "aes-256-gcm",
            key,
            Buffer.from(encrypted.iv, "base64")
        );
        decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
        return Buffer.concat([
            decipher.update(Buffer.from(encrypted.ciphertext, "base64")),
            decipher.final()
        ]).toString("utf8");
    } catch {
        throw makeError("IMAGE_GLOBAL_QUEUE_PROMPT_DECRYPT_FAILED");
    }
}

function getNextUtcReset(from = new Date()) {
    const date = from instanceof Date ? from : new Date(from);
    if (!Number.isFinite(date.getTime())) {
        throw makeError("IMAGE_GLOBAL_QUEUE_RESET_DATE_INVALID");
    }

    return new Date(Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() + 1,
        0, 0, 0, 0
    ));
}

function createImageGenerationGlobalQueue(dependencies) {
    if (
        !dependencies ||
        typeof dependencies !== "object" ||
        !dependencies.dbPool ||
        typeof dependencies.dbPool.connect !== "function"
    ) {
        throw makeError("IMAGE_GLOBAL_QUEUE_DATABASE_POOL_REQUIRED");
    }

    const dbPool = dependencies.dbPool;
    const encryptionKey = deriveEncryptionKey(dependencies.encryptionSecret);
    const leaseMs = Number.isSafeInteger(dependencies.leaseMs) &&
        dependencies.leaseMs >= 60_000 && dependencies.leaseMs <= 15 * 60_000
        ? dependencies.leaseMs
        : DEFAULT_LEASE_MS;

    async function withGlobalTransaction(callback) {
        if (typeof callback !== "function") {
            throw makeError("IMAGE_GLOBAL_QUEUE_CALLBACK_REQUIRED");
        }

        const client = await dbPool.connect();
        let transactionOpen = false;

        try {
            await client.query("BEGIN");
            transactionOpen = true;
            await client.query(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                [LOCK_KEY]
            );

            const result = await callback(client);
            await client.query("COMMIT");
            transactionOpen = false;
            return result;
        } catch (error) {
            if (transactionOpen) {
                await client.query("ROLLBACK").catch(() => {});
            }
            throw error;
        } finally {
            client.release();
        }
    }

    async function readQueueStatus(client, identity) {
        const result = await client.query(
            `SELECT request_id, user_id, chat_id, status, queue_id,
                    created_at, updated_at, started_at, completed_at,
                    error_code
             FROM public.zenix_image_generation_queue
             WHERE request_id = $1 AND user_id = $2 AND chat_id = $3
             LIMIT 1`,
            [identity.requestId, identity.userId, identity.chatId]
        );

        if (result.rowCount === 0) return null;

        const row = result.rows[0];
        // Exact fair-scheduler position depends on per-user dispatch history.
        // Do not expose a misleading FIFO position as the queue is round-robin.
        const queuePosition = null;

        return Object.freeze({
            requestId: row.request_id,
            userId: row.user_id,
            chatId: row.chat_id,
            status: row.status,
            queuePosition,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            startedAt: row.started_at,
            completedAt: row.completed_at,
            errorCode: row.error_code
        });
    }

    async function enqueue(input) {
        const identity = validateIdentity(input);
        const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
        if (!prompt || prompt.length > 4000) {
            throw makeError("IMAGE_GLOBAL_QUEUE_PROMPT_INVALID");
        }

        const promptHash = hashPrompt(prompt);
        const encrypted = encryptPrompt(prompt, encryptionKey);

        return withGlobalTransaction(async client => {
            await client.query(
                `INSERT INTO public.zenix_image_generation_queue
                    (request_id, user_id, chat_id, prompt_hash,
                     prompt_ciphertext, prompt_iv, prompt_tag, status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'QUEUED')
                 ON CONFLICT (request_id) DO NOTHING`,
                [
                    identity.requestId,
                    identity.userId,
                    identity.chatId,
                    promptHash,
                    encrypted.ciphertext,
                    encrypted.iv,
                    encrypted.tag
                ]
            );

            const existing = await client.query(
                `SELECT user_id, chat_id, prompt_hash
                 FROM public.zenix_image_generation_queue
                 WHERE request_id = $1
                 LIMIT 1`,
                [identity.requestId]
            );

            if (
                existing.rowCount !== 1 ||
                existing.rows[0].user_id !== identity.userId ||
                String(existing.rows[0].chat_id).toLowerCase() !== identity.chatId ||
                existing.rows[0].prompt_hash !== promptHash
            ) {
                throw makeError("IMAGE_GLOBAL_QUEUE_IDEMPOTENCY_CONFLICT");
            }

            return readQueueStatus(client, identity);
        });
    }

    async function getStatus(input) {
        const identity = validateIdentity(input);
        const client = await dbPool.connect();
        try {
            return await readQueueStatus(client, identity);
        } finally {
            client.release();
        }
    }

    async function getGlobalState() {
        const result = await dbPool.query(
            `SELECT global_blocked_until, global_block_reason,
                    pollinations_next_allowed_at,
                    active_request_id, active_lease_expires_at, updated_at
             FROM public.zenix_image_generation_queue_state
             WHERE singleton_id = 1
             LIMIT 1`
        );
        if (result.rowCount !== 1) {
            throw makeError("IMAGE_GLOBAL_QUEUE_STATE_MISSING");
        }
        return Object.freeze({
            blockedUntil: result.rows[0].global_blocked_until,
            blockReason: result.rows[0].global_block_reason,
            pollinationsNextAllowedAt: result.rows[0].pollinations_next_allowed_at,
            activeRequestId: result.rows[0].active_request_id,
            activeLeaseExpiresAt: result.rows[0].active_lease_expires_at,
            updatedAt: result.rows[0].updated_at
        });
    }

    async function claimNext() {
        return withGlobalTransaction(async client => {
            const stateResult = await client.query(
                `SELECT active_request_id, active_lease_owner, active_lease_expires_at
                 FROM public.zenix_image_generation_queue_state
                 WHERE singleton_id = 1
                 FOR UPDATE`
            );
            if (stateResult.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_STATE_MISSING");
            }

            // A provider daily allocation belongs to the user's own provider account.
            // Never use the legacy singleton global-block fields to pause other users.
            const state = stateResult.rows[0];

            if (state.active_request_id) {
                const expiry = state.active_lease_expires_at
                    ? new Date(state.active_lease_expires_at).getTime()
                    : 0;
                if (expiry > Date.now()) {
                    return Object.freeze({
                        claimed: false,
                        reason: "GLOBAL_WORKER_BUSY",
                        activeRequestId: state.active_request_id
                    });
                }

                await client.query(
                    `UPDATE public.zenix_image_generation_queue
                     SET status = CASE
                            WHEN status = 'CLAIMED' THEN 'QUEUED'
                            WHEN status = 'PROVIDER_STARTED' THEN 'RECOVERY_REQUIRED'
                            ELSE status
                         END,
                         error_code = CASE
                            WHEN status = 'PROVIDER_STARTED'
                                THEN 'IMAGE_GLOBAL_QUEUE_WORKER_LOST_AFTER_PROVIDER_START'
                            ELSE error_code
                         END,
                         updated_at = clock_timestamp()
                     WHERE request_id = $1
                       AND status IN ('CLAIMED', 'PROVIDER_STARTED')`,
                    [state.active_request_id]
                );
                await client.query(
                    `UPDATE public.zenix_image_generation_queue_state
                     SET active_request_id = NULL,
                         active_lease_owner = NULL,
                         active_lease_expires_at = NULL,
                         updated_at = clock_timestamp()
                     WHERE singleton_id = 1`
                );
            }

            const candidateResult = await client.query(
                `SELECT q.request_id, q.user_id, q.chat_id, q.attempt_count,
                        q.prompt_ciphertext, q.prompt_iv, q.prompt_tag
                 FROM public.zenix_image_generation_queue q
                 LEFT JOIN public.zenix_image_generation_queue_fairness f
                   ON f.user_id = q.user_id
                 WHERE q.status = 'QUEUED'
                   AND NOT EXISTS (
                       SELECT 1
                       FROM public.zenix_image_generation_queue_user_limits limits
                       WHERE limits.user_id = q.user_id
                         AND limits.provider_id = 'cloudflare_workers_ai'
                         AND limits.blocked_until > clock_timestamp()
                   )
                   AND q.queue_id = (
                       SELECT MIN(q2.queue_id)
                       FROM public.zenix_image_generation_queue q2
                       WHERE q2.user_id = q.user_id
                         AND q2.status = 'QUEUED'
                   )
                 ORDER BY f.last_dispatched_at ASC NULLS FIRST,
                          q.created_at ASC, q.queue_id ASC
                 LIMIT 1
                 FOR UPDATE OF q SKIP LOCKED`
            );

            if (candidateResult.rowCount === 0) {
                return Object.freeze({ claimed: false, reason: "QUEUE_EMPTY" });
            }

            const candidate = candidateResult.rows[0];
            const queueAttempt = candidate.attempt_count;

            if (
                !Number.isSafeInteger(queueAttempt) ||
                queueAttempt < 0 ||
                queueAttempt > 1000000
            ) {
                throw makeError("IMAGE_GLOBAL_QUEUE_ATTEMPT_COUNT_INVALID");
            }

            const leaseOwner = crypto.randomUUID();
            const leaseExpiry = new Date(Date.now() + leaseMs);

            await client.query(
                `UPDATE public.zenix_image_generation_queue
                 SET status = 'CLAIMED',
                     attempt_count = attempt_count + 1,
                     updated_at = clock_timestamp(),
                     started_at = COALESCE(started_at, clock_timestamp())
                 WHERE request_id = $1 AND status = 'QUEUED'`,
                [candidate.request_id]
            );

            await client.query(
                `INSERT INTO public.zenix_image_generation_queue_fairness
                    (user_id, last_dispatched_at, dispatch_count)
                 VALUES ($1, clock_timestamp(), 1)
                 ON CONFLICT (user_id) DO UPDATE SET
                    last_dispatched_at = EXCLUDED.last_dispatched_at,
                    dispatch_count = public.zenix_image_generation_queue_fairness.dispatch_count + 1`,
                [candidate.user_id]
            );

            await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET active_request_id = $1,
                     active_lease_owner = $2,
                     active_lease_expires_at = $3,
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1`,
                [candidate.request_id, leaseOwner, leaseExpiry.toISOString()]
            );

            const prompt = decryptPrompt({
                ciphertext: candidate.prompt_ciphertext,
                iv: candidate.prompt_iv,
                tag: candidate.prompt_tag
            }, encryptionKey);

            return Object.freeze({
                claimed: true,
                requestId: candidate.request_id,
                userId: candidate.user_id,
                chatId: candidate.chat_id,
                prompt,
                queueAttempt,
                leaseOwner,
                leaseExpiresAt: leaseExpiry.toISOString()
            });
        });
    }

    async function renewLease(input) {
        if (
            !input ||
            typeof input.requestId !== "string" ||
            !UUID_PATTERN.test(input.requestId) ||
            typeof input.leaseOwner !== "string" ||
            !UUID_PATTERN.test(input.leaseOwner)
        ) {
            throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_IDENTITY_INVALID");
        }

        return withGlobalTransaction(async client => {
            const result = await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET active_lease_expires_at =
                         clock_timestamp() + ($3::bigint * INTERVAL '1 millisecond'),
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1
                   AND active_request_id = $1
                   AND active_lease_owner = $2
                   AND active_lease_expires_at > clock_timestamp()
                 RETURNING active_lease_expires_at`,
                [input.requestId, input.leaseOwner, leaseMs]
            );

            if (result.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH");
            }

            return Object.freeze({
                renewed: true,
                leaseExpiresAt: result.rows[0].active_lease_expires_at
            });
        });
    }
    async function markProviderStarted(input) {
        return withGlobalTransaction(async client => {
            const result = await client.query(
                `UPDATE public.zenix_image_generation_queue q
                 SET status = 'PROVIDER_STARTED', updated_at = clock_timestamp()
                 FROM public.zenix_image_generation_queue_state s
                 WHERE s.singleton_id = 1
                   AND s.active_request_id = $1
                   AND s.active_lease_owner = $2
                   AND s.active_lease_expires_at > clock_timestamp()
                   AND q.request_id = $1
                   AND q.status = 'CLAIMED'
                 RETURNING q.request_id`,
                [input?.requestId, input?.leaseOwner]
            );
            if (result.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH");
            }
            return true;
        });
    }

    async function finish(input, status, errorCode = null) {
        return withGlobalTransaction(async client => {
            const result = await client.query(
                `UPDATE public.zenix_image_generation_queue q
                 SET status = $3,
                     error_code = $4,
                     updated_at = clock_timestamp(),
                     completed_at = CASE WHEN $3::varchar(24) IN ('COMPLETED', 'FAILED')
                         THEN clock_timestamp() ELSE NULL END
                 FROM public.zenix_image_generation_queue_state s
                 WHERE s.singleton_id = 1
                   AND s.active_request_id = $1
                   AND s.active_lease_owner = $2
                   AND s.active_lease_expires_at > clock_timestamp()
                   AND q.request_id = $1
                   AND q.status IN ('CLAIMED', 'PROVIDER_STARTED')
                 RETURNING q.request_id`,
                [input?.requestId, input?.leaseOwner, status, errorCode]
            );
            if (result.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH");
            }
            await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET active_request_id = NULL,
                     active_lease_owner = NULL,
                     active_lease_expires_at = NULL,
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1 AND active_request_id = $1`,
                [input.requestId]
            );
            return true;
        });
    }

    async function complete(input) {
        return finish(input, "COMPLETED", null);
    }

    async function fail(input) {
        const code = typeof input?.errorCode === "string" &&
            /^[A-Z0-9_]{1,100}$/.test(input.errorCode)
            ? input.errorCode
            : "IMAGE_GENERATION_FAILED";
        return finish(input, input?.providerOutcomeKnownFailed === true
            ? "FAILED"
            : "RECOVERY_REQUIRED", code);
    }

    async function deferAfterProviderDailyLimit(input) {
        if (
            !input ||
            typeof input.requestId !== "string" ||
            !UUID_PATTERN.test(input.requestId) ||
            typeof input.leaseOwner !== "string" ||
            !UUID_PATTERN.test(input.leaseOwner) ||
            typeof input.userId !== "string" ||
            !USER_ID_PATTERN.test(input.userId) ||
            input.providerId !== "cloudflare_workers_ai"
        ) {
            throw makeError("IMAGE_GLOBAL_QUEUE_PROVIDER_LIMIT_IDENTITY_INVALID");
        }

        const resetAt = getNextUtcReset();
        return withGlobalTransaction(async client => {
            const result = await client.query(
                `UPDATE public.zenix_image_generation_queue q
                 SET status = 'QUEUED',
                     error_code = NULL,
                     updated_at = clock_timestamp()
                 FROM public.zenix_image_generation_queue_state s
                 WHERE s.singleton_id = 1
                   AND s.active_request_id = $1
                   AND s.active_lease_owner = $2
                   AND s.active_lease_expires_at > clock_timestamp()
                   AND q.request_id = $1
                   AND q.user_id = $3
                   AND q.status IN ('CLAIMED', 'PROVIDER_STARTED')
                 RETURNING q.request_id`,
                [input.requestId, input.leaseOwner, input.userId]
            );
            if (result.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH");
            }

            await client.query(
                `INSERT INTO public.zenix_image_generation_queue_user_limits AS current_limit
                    (user_id, provider_id, blocked_until, block_reason)
                 VALUES ($1, $2, $3, 'DAILY_FREE_ALLOCATION_EXHAUSTED')
                 ON CONFLICT (user_id, provider_id) DO UPDATE SET
                    blocked_until = GREATEST(
                        current_limit.blocked_until,
                        EXCLUDED.blocked_until
                    ),
                    block_reason = EXCLUDED.block_reason,
                    updated_at = clock_timestamp()`,
                [input.userId, input.providerId, resetAt.toISOString()]
            );

            const released = await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET active_request_id = NULL,
                     active_lease_owner = NULL,
                     active_lease_expires_at = NULL,
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1
                   AND active_request_id = $1
                   AND active_lease_owner = $2
                   AND active_lease_expires_at > clock_timestamp()
                 RETURNING singleton_id`,
                [input.requestId, input.leaseOwner]
            );
            if (released.rowCount !== 1) {
                throw makeError("IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH");
            }

            return Object.freeze({
                deferred: true,
                userId: input.userId,
                providerId: input.providerId,
                blockedUntil: resetAt.toISOString()
            });
        });
    }

    async function reservePollinationsSlot() {
        return withGlobalTransaction(async client => {
            const reserved = await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET pollinations_next_allowed_at = clock_timestamp() + INTERVAL '45 seconds',
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1
                   AND (
                       pollinations_next_allowed_at IS NULL OR
                       pollinations_next_allowed_at <= clock_timestamp()
                   )
                 RETURNING pollinations_next_allowed_at`
            );

            if (reserved.rowCount === 1) {
                return Object.freeze({
                    reserved: true,
                    nextAllowedAt: reserved.rows[0].pollinations_next_allowed_at
                });
            }

            const blocked = await client.query(
                `SELECT GREATEST(
                           1,
                           CEIL(EXTRACT(EPOCH FROM (
                               pollinations_next_allowed_at - clock_timestamp()
                           )))
                       )::integer AS retry_after_seconds
                 FROM public.zenix_image_generation_queue_state
                 WHERE singleton_id = 1
                 LIMIT 1`
            );
            if (blocked.rowCount !== 1) {
                throw makeError('IMAGE_GLOBAL_QUEUE_STATE_MISSING');
            }

            return Object.freeze({
                reserved: false,
                retryAfterSeconds: Math.min(3600, Math.max(1, Number(blocked.rows[0].retry_after_seconds) || 1))
            });
        });
    }

    async function extendPollinationsCooldown(retryAfterSeconds) {
        if (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1 || retryAfterSeconds > 3600) {
            throw makeError('IMAGE_GLOBAL_QUEUE_POLLINATIONS_RETRY_AFTER_INVALID');
        }

        return withGlobalTransaction(async client => {
            const result = await client.query(
                `UPDATE public.zenix_image_generation_queue_state
                 SET pollinations_next_allowed_at = GREATEST(
                         pollinations_next_allowed_at,
                         clock_timestamp() + ($1::bigint * INTERVAL '1 second')
                     ),
                     updated_at = clock_timestamp()
                 WHERE singleton_id = 1
                 RETURNING pollinations_next_allowed_at`,
                [retryAfterSeconds]
            );
            if (result.rowCount !== 1) {
                throw makeError('IMAGE_GLOBAL_QUEUE_STATE_MISSING');
            }

            return Object.freeze({
                extended: true,
                nextAllowedAt: result.rows[0].pollinations_next_allowed_at
            });
        });
    }

    return Object.freeze({
        enqueue,
        getStatus,
        getGlobalState,
        reservePollinationsSlot,
        extendPollinationsCooldown,
        claimNext,
        renewLease,
        markProviderStarted,
        complete,
        fail,
        deferAfterProviderDailyLimit
    });
}

module.exports = {
    createImageGenerationGlobalQueue,
    validateIdentity,
    deriveEncryptionKey,
    encryptPrompt,
    decryptPrompt,
    hashPrompt,
    getNextUtcReset,
    IMAGE_GLOBAL_QUEUE_STATUSES: QUEUE_STATUSES
};
