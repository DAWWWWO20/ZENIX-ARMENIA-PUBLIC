"use strict";

const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_LEASE_HEARTBEAT_MS = 60000;

function makeError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function safeErrorCode(error) {
    const value = error?.code || error?.message;
    return typeof value === "string" && /^[A-Z0-9_]{1,100}$/.test(value)
        ? value
        : "IMAGE_GLOBAL_QUEUE_WORKER_FAILED";
}

function createImageGenerationGlobalQueueWorker(dependencies) {
    if (!dependencies || typeof dependencies !== "object") {
        throw makeError("IMAGE_GLOBAL_QUEUE_WORKER_DEPENDENCIES_REQUIRED");
    }

    const queue = dependencies.queue;
    const processClaimed = dependencies.processClaimed;

    for (const name of [
        "claimNext",
        "markProviderStarted",
        "renewLease",
        "complete",
        "fail",
        "deferAfterProviderDailyLimit"
    ]) {
        if (typeof queue?.[name] !== "function") {
            throw makeError("IMAGE_GLOBAL_QUEUE_WORKER_QUEUE_MISSING_" + name.toUpperCase());
        }
    }

    if (typeof processClaimed !== "function") {
        throw makeError("IMAGE_GLOBAL_QUEUE_WORKER_PROCESSOR_REQUIRED");
    }

    const pollIntervalMs = Number.isSafeInteger(dependencies.pollIntervalMs) &&
        dependencies.pollIntervalMs >= 500 && dependencies.pollIntervalMs <= 60000
        ? dependencies.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;

    const leaseHeartbeatMs = Number.isSafeInteger(dependencies.leaseHeartbeatMs) &&
        dependencies.leaseHeartbeatMs >= 5 && dependencies.leaseHeartbeatMs <= 300000
        ? dependencies.leaseHeartbeatMs
        : DEFAULT_LEASE_HEARTBEAT_MS;

    const onError = typeof dependencies.onError === "function"
        ? dependencies.onError
        : error => console.error(
            "ZENIX IMAGE GLOBAL QUEUE WORKER ERROR:",
            safeErrorCode(error)
        );

    let timer = null;
    let started = false;
    let stopped = false;
    let pumping = false;

    async function executeClaim(claim) {
        if (
            !claim ||
            typeof claim.requestId !== "string" ||
            typeof claim.leaseOwner !== "string"
        ) {
            throw makeError("IMAGE_GLOBAL_QUEUE_WORKER_CLAIM_INVALID");
        }

        const abortController = new AbortController();
        const signal = abortController.signal;
        let heartbeatTimer = null;
        let heartbeatInFlight = null;
        let heartbeatError = null;
        let providerStarted = false;
        let providerStartPromise = null;
        let heartbeatStopped = false;

        const leaseLostError = () => makeError(
            "IMAGE_GLOBAL_QUEUE_WORKER_LEASE_RENEWAL_FAILED"
        );

        const abortForLeaseLoss = error => {
            if (!heartbeatError) heartbeatError = error || leaseLostError();
            if (!signal.aborted) abortController.abort(leaseLostError());
        };

        const stopHeartbeat = async () => {
            if (!heartbeatStopped) {
                heartbeatStopped = true;
                if (heartbeatTimer) clearInterval(heartbeatTimer);
                heartbeatTimer = null;
            }
            if (heartbeatInFlight) await heartbeatInFlight;
        };

        heartbeatTimer = setInterval(() => {
            if (heartbeatInFlight || heartbeatError || signal.aborted) return;

            heartbeatInFlight = Promise.resolve()
                .then(() => queue.renewLease({
                    requestId: claim.requestId,
                    leaseOwner: claim.leaseOwner
                }))
                .catch(error => {
                    // Abort processing immediately; executeClaim reports the normalized lease error.
                    abortForLeaseLoss(error);
                })
                .finally(() => {
                    heartbeatInFlight = null;
                });
        }, leaseHeartbeatMs);
        heartbeatTimer.unref?.();

        try {
            const onProviderStart = () => {
                if (signal.aborted) {
                    return Promise.reject(signal.reason || leaseLostError());
                }
                if (!providerStartPromise) {
                    providerStartPromise = Promise.resolve().then(async () => {
                        if (signal.aborted) throw signal.reason || leaseLostError();
                        try {
                            await queue.markProviderStarted({
                                requestId: claim.requestId,
                                leaseOwner: claim.leaseOwner
                            });
                        } catch (error) {
                            if (error?.code === "IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH") {
                                abortForLeaseLoss(error);
                                throw signal.reason || leaseLostError();
                            }
                            throw error;
                        }
                        providerStarted = true;
                        if (signal.aborted) throw signal.reason || leaseLostError();
                        return true;
                    });
                }
                return providerStartPromise;
            };

            const result = await processClaimed(Object.freeze({
                ...claim,
                signal,
                onProviderStart
            }));

            // Drain an in-flight heartbeat before any terminal queue mutation.
            // Otherwise a late renewal failure could race with complete/fail.
            await stopHeartbeat();
            if (heartbeatError || signal.aborted) throw leaseLostError();

            if (result?.dailyLimit === true) {
                if (result.dailyLimitProvider !== "cloudflare_workers_ai") {
                    throw makeError("IMAGE_GLOBAL_QUEUE_DAILY_LIMIT_PROVIDER_INVALID");
                }

                const deferred = await queue.deferAfterProviderDailyLimit({
                    requestId: claim.requestId,
                    leaseOwner: claim.leaseOwner,
                    userId: claim.userId,
                    providerId: result.dailyLimitProvider
                });

                return Object.freeze({
                    processed: true,
                    status: "DEFERRED",
                    userId: deferred?.userId || claim.userId,
                    providerId: deferred?.providerId || result.dailyLimitProvider,
                    blockedUntil: deferred?.blockedUntil || null
                });
            }

            if (result?.success === true) {
                if (result.alreadyCompleted === true && providerStarted) {
                    throw makeError("IMAGE_GLOBAL_QUEUE_ALREADY_COMPLETED_AFTER_PROVIDER_START");
                }

                if (result.alreadyCompleted !== true && !providerStarted) {
                    throw makeError("IMAGE_GLOBAL_QUEUE_PROVIDER_START_NOT_RECORDED");
                }

                await queue.complete({
                    requestId: claim.requestId,
                    leaseOwner: claim.leaseOwner
                });

                return Object.freeze({
                    processed: true,
                    status: "COMPLETED",
                    ...(result.alreadyCompleted === true
                        ? { alreadyCompleted: true }
                        : {})
                });
            }

            await queue.fail({
                requestId: claim.requestId,
                leaseOwner: claim.leaseOwner,
                errorCode: safeErrorCode({
                    code: result?.errorCode || "IMAGE_GLOBAL_QUEUE_PROCESSING_FAILED"
                }),
                providerOutcomeKnownFailed:
                    result?.providerOutcomeKnownFailed === true || !providerStarted
            });

            return Object.freeze({
                processed: true,
                status: result?.providerOutcomeKnownFailed === true
                    ? "FAILED"
                    : "RECOVERY_REQUIRED"
            });

        } catch (error) {
            const leaseLost = heartbeatError || signal.aborted ||
                error?.code === "IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH" ||
                error?.code === "IMAGE_GLOBAL_QUEUE_WORKER_LEASE_RENEWAL_FAILED";

            if (leaseLost) {
                abortForLeaseLoss(error);
                const reported = leaseLostError();
                try {
                    onError(reported);
                } catch {
                    // Error reporting must not destabilize the worker.
                }
                // The lease is no longer authoritative. Let the database lease
                // expiry/reclaim path recover the queue; do not call fail() with it.
                return Object.freeze({
                    processed: true,
                    status: "LEASE_LOST",
                    errorCode: safeErrorCode(reported)
                });
            }

            try {
                await queue.fail({
                    requestId: claim.requestId,
                    leaseOwner: claim.leaseOwner,
                    errorCode: safeErrorCode(error),
                    providerOutcomeKnownFailed: !providerStarted
                });
            } catch (queueError) {
                if (queueError?.code === "IMAGE_GLOBAL_QUEUE_LEASE_MISMATCH") {
                    abortForLeaseLoss(queueError);
                    const reported = leaseLostError();
                    try { onError(reported); } catch { /* preserve worker stability */ }
                    return Object.freeze({
                        processed: true,
                        status: "LEASE_LOST",
                        errorCode: safeErrorCode(reported)
                    });
                }
                try {
                    onError(queueError);
                } catch {
                    // Preserve the original processing error.
                }
            }

            try {
                onError(error);
            } catch {
                // Error reporting must not destabilize the worker.
            }

            return Object.freeze({
                processed: true,
                status: providerStarted ? "RECOVERY_REQUIRED" : "FAILED",
                errorCode: safeErrorCode(error)
            });

        } finally {
            await stopHeartbeat();
        }
    }

    async function pumpOnce() {
        if (pumping || stopped) {
            return Object.freeze({ processed: 0, skipped: true });
        }

        pumping = true;
        let processed = 0;

        try {
            while (!stopped) {
                const claim = await queue.claimNext();

                if (!claim?.claimed) {
                    break;
                }

                const result = await executeClaim(claim);
                processed++;

                // A user-scoped provider limit must not pause other users in this pump.
                // Only a lost lease stops the current dispatch loop.
                if (result.status === "LEASE_LOST") break;
            }

            return Object.freeze({ processed, skipped: false });

        } catch (error) {
            try {
                onError(error);
            } catch {
                // Keep the scheduler alive even if its logger fails.
            }

            return Object.freeze({
                processed,
                skipped: false,
                errorCode: safeErrorCode(error)
            });

        } finally {
            pumping = false;
        }
    }

    function start() {
        if (started) return false;

        started = true;
        stopped = false;
        timer = setInterval(() => {
            void pumpOnce();
        }, pollIntervalMs);
        timer.unref?.();
        void pumpOnce();
        return true;
    }

    function stop() {
        if (!started) return false;

        stopped = true;
        started = false;
        if (timer) clearInterval(timer);
        timer = null;
        return true;
    }

    return Object.freeze({
        start,
        stop,
        pumpOnce,
        isRunning: () => pumping,
        isStarted: () => started
    });
}

module.exports = {
    createImageGenerationGlobalQueueWorker,
    DEFAULT_POLL_INTERVAL_MS,
    DEFAULT_LEASE_HEARTBEAT_MS
};
