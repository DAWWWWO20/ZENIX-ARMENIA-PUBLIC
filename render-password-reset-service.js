"use strict";

const crypto = require("node:crypto");
const net = require("node:net");

function createRenderPasswordResetService(options = {}) {
    const {
        dbPool,
        authSecret,
        hashPassword,
        createPasswordResetEmail,
        sendEmail,
        codeLifetimeMs = 10 * 60 * 1000,
        resendCooldownMs = 60 * 1000,
        maxAttempts = 5,
        ipWindowMs = 15 * 60 * 1000,
        ipMaxRequests = 10
    } = options;

    if (!dbPool || typeof dbPool.query !== "function" || typeof dbPool.connect !== "function") {
        throw new Error("INVALID_RENDER_PASSWORD_RESET_DATABASE");
    }
    if (typeof authSecret !== "string" || authSecret.length < 32) {
        throw new Error("INVALID_RENDER_PASSWORD_RESET_SECRET");
    }
    if (typeof hashPassword !== "function" || typeof createPasswordResetEmail !== "function" || typeof sendEmail !== "function") {
        throw new Error("INVALID_RENDER_PASSWORD_RESET_DEPENDENCY");
    }

    function normalizeEmail(email) {
        if (typeof email !== "string" || email.length > 320) {
            throw new Error("INVALID_EMAIL");
        }
        const normalized = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
            throw new Error("INVALID_EMAIL");
        }
        return normalized;
    }

    function hashPasswordResetCode(email, code) {
        return crypto.createHmac("sha256", authSecret)
            .update("zenix-password-reset:v1:" + email + ":" + code, "utf8")
            .digest("hex");
    }

    function normalizeClientIp(clientIp) {
        if (typeof clientIp !== "string") return "unknown";
        const value = clientIp.trim();
        return net.isIP(value) ? value : "unknown";
    }

    async function consumeIpRateLimit(clientIp) {
        const ip = normalizeClientIp(clientIp);
        const ipHash = crypto.createHmac("sha256", authSecret)
            .update("zenix-password-reset-ip:v1:" + ip, "utf8")
            .digest("hex");

        const result = await dbPool.query(
            `INSERT INTO public.zenix_password_reset_rate_limits AS current_limit
                (ip_hash, window_started_at, request_count, updated_at)
             VALUES ($1, NOW(), 1, NOW())
             ON CONFLICT (ip_hash) DO UPDATE SET
                window_started_at = CASE
                    WHEN current_limit.window_started_at <=
                        NOW() - make_interval(secs => $2::double precision / 1000.0)
                    THEN NOW()
                    ELSE current_limit.window_started_at
                END,
                request_count = CASE
                    WHEN current_limit.window_started_at <=
                        NOW() - make_interval(secs => $2::double precision / 1000.0)
                    THEN 1
                    ELSE LEAST(current_limit.request_count + 1, $3::integer + 1)
                END,
                updated_at = NOW()
             RETURNING request_count`,
            [ipHash, ipWindowMs, ipMaxRequests]
        );

        const count = Number(result.rows?.[0]?.request_count);
        if (!Number.isSafeInteger(count) || count < 1) {
            throw new Error("PASSWORD_RESET_RATE_LIMIT_DATABASE_ERROR");
        }

        // Opportunistically remove expired hashed-IP buckets.
        await dbPool.query(
            `DELETE FROM public.zenix_password_reset_rate_limits
             WHERE updated_at < NOW() - INTERVAL '30 days'`
        );

        return count <= ipMaxRequests;
    }

    async function withTransaction(callback) {
        const client = await dbPool.connect();
        let started = false;
        try {
            await client.query("BEGIN");
            started = true;
            const value = await callback(client);
            await client.query("COMMIT");
            started = false;
            return value;
        } catch (error) {
            if (started) {
                try {
                    await client.query("ROLLBACK");
                } catch (rollbackError) {
                    console.error("PASSWORD RESET ROLLBACK ERROR:", rollbackError.message);
                }
            }
            throw error;
        } finally {
            client.release();
        }
    }

    async function requestPasswordReset(email, clientIp) {
        const normalizedEmail = normalizeEmail(email);
        const ipAllowed = await consumeIpRateLimit(clientIp);
        if (!ipAllowed) return { accepted: true, rateLimited: true };

        let emailPayload = null;

        await withTransaction(async client => {
            const result = await client.query(
                `SELECT id, name, email, email_verification_status,
                        password_reset_last_sent_at
                 FROM public.zenix_users
                 WHERE lower(btrim(email)) = $1
                 LIMIT 1
                 FOR UPDATE`,
                [normalizedEmail]
            );

            if (result.rows.length !== 1) return;

            const user = result.rows[0];
            if (! ["legacy", "verified"].includes(user.email_verification_status)) return;

            if (user.password_reset_last_sent_at != null) {
                const lastSent = new Date(user.password_reset_last_sent_at).getTime();
                if (!Number.isFinite(lastSent) || Date.now() - lastSent < resendCooldownMs) {
                    return;
                }
            }

            const code = crypto.randomInt(0, 100000000).toString().padStart(8, "0");
            const codeHash = hashPasswordResetCode(normalizedEmail, code);
            emailPayload = createPasswordResetEmail({
                name: user.name,
                email: user.email,
                code
            });

            await client.query(
                `UPDATE public.zenix_users
                 SET password_reset_code_hash = $2,
                     password_reset_expires_at = NOW() + make_interval(secs => $3::double precision / 1000.0),
                     password_reset_attempts = 0,
                     password_reset_last_sent_at = NOW()
                 WHERE id = $1`,
                [user.id, codeHash, codeLifetimeMs]
            );
        });

        if (emailPayload) {
            try {
                await sendEmail(emailPayload);
            } catch (error) {
                // Keep the public response generic to avoid account enumeration.
                console.error("PASSWORD RESET EMAIL SEND ERROR:", error.message);
            }
        }

        return { accepted: true, rateLimited: false };
    }

    async function completePasswordReset({ email, code, newPassword, clientIp } = {}) {
        const normalizedEmail = normalizeEmail(email);
        if (typeof code !== "string" || !/^\d{8}$/.test(code)) {
            throw new Error("INVALID_OR_EXPIRED_RESET_CODE");
        }
        if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128) {
            throw new Error("INVALID_PASSWORD");
        }

        const ipAllowed = await consumeIpRateLimit(clientIp);
        if (!ipAllowed) return { completed: false, rateLimited: true };

        const completed = await withTransaction(async client => {
            const result = await client.query(
                `SELECT id, password_reset_code_hash,
                        password_reset_expires_at,
                        password_reset_attempts,
                        auth_token_version
                 FROM public.zenix_users
                 WHERE lower(btrim(email)) = $1
                 LIMIT 1
                 FOR UPDATE`,
                [normalizedEmail]
            );

            if (result.rows.length !== 1) return false;
            const user = result.rows[0];
            const storedHash = user.password_reset_code_hash;

            if (typeof storedHash !== "string" || !/^[a-f0-9]{64}$/i.test(storedHash)) {
                return false;
            }

            const expiresAt = user.password_reset_expires_at == null
                ? NaN
                : new Date(user.password_reset_expires_at).getTime();
            let attempts = Number(user.password_reset_attempts);
            if (!Number.isSafeInteger(attempts) || attempts < 0) attempts = maxAttempts;

            if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || attempts >= maxAttempts) {
                await client.query(
                    `UPDATE public.zenix_users
                     SET password_reset_code_hash = NULL,
                         password_reset_expires_at = NULL,
                         password_reset_attempts = $2
                     WHERE id = $1`,
                    [user.id, maxAttempts]
                );
                return false;
            }

            const suppliedHash = hashPasswordResetCode(normalizedEmail, code);
            const storedBuffer = Buffer.from(storedHash, "hex");
            const suppliedBuffer = Buffer.from(suppliedHash, "hex");
            const matches = storedBuffer.length === suppliedBuffer.length &&
                crypto.timingSafeEqual(storedBuffer, suppliedBuffer);

            if (!matches) {
                const nextAttempts = attempts + 1;
                await client.query(
                    `UPDATE public.zenix_users
                     SET password_reset_attempts = $2,
                         password_reset_code_hash = CASE WHEN $2 >= $3 THEN NULL ELSE password_reset_code_hash END,
                         password_reset_expires_at = CASE WHEN $2 >= $3 THEN NULL ELSE password_reset_expires_at END
                     WHERE id = $1`,
                    [user.id, nextAttempts, maxAttempts]
                );
                return false;
            }

            const currentVersion = Number(user.auth_token_version ?? 0);
            if (!Number.isSafeInteger(currentVersion) || currentVersion < 0 || currentVersion >= 2147483647) {
                throw new Error("INVALID_AUTH_TOKEN_VERSION");
            }

            const passwordData = hashPassword(newPassword);
            const update = await client.query(
                `UPDATE public.zenix_users
                 SET password_salt = $2,
                     password_hash = $3,
                     auth_token_version = auth_token_version + 1,
                     password_reset_code_hash = NULL,
                     password_reset_expires_at = NULL,
                     password_reset_attempts = 0,
                     password_reset_last_sent_at = NULL
                 WHERE id = $1
                   AND auth_token_version = $4`,
                [user.id, passwordData.passwordSalt, passwordData.passwordHash, currentVersion]
            );

            if (update.rowCount !== 1) throw new Error("PASSWORD_RESET_UPDATE_CONFLICT");
            return true;
        });

        return { completed, rateLimited: false };
    }

    return {
        consumeIpRateLimit,
        requestPasswordReset,
        completePasswordReset
    };
}

module.exports = { createRenderPasswordResetService };
