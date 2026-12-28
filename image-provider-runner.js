"use strict";

function makeError(code, status) {
    const error = new Error(code);
    error.code = code;
    error.status = status;
    return error;
}

/**
 * Executes only providers that have both registry availability and a local adapter.
 * A provider is retried only after a definite HTTP 429. The route callback is
 * signalled once for the whole provider chain, preserving the one-reservation flow.
 */
async function executeImageProviderFallback(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_RUNNER_OPTIONS");
    }

    const registry = options.registry;
    const adapters = options.adapters;
    const onProviderStart = options.onProviderStart;
    const signal = options.signal;

    if (signal !== undefined && (
        !signal || typeof signal.aborted !== "boolean" ||
        typeof signal.addEventListener !== "function"
    )) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_ABORT_SIGNAL");
    }

    if (!registry || typeof registry.getActiveProviders !== "function" ||
        typeof registry.selectNextFallback !== "function") {
        throw new TypeError("INVALID_IMAGE_PROVIDER_REGISTRY");
    }
    if (!adapters || typeof adapters !== "object" || Array.isArray(adapters)) {
        throw new TypeError("INVALID_IMAGE_PROVIDER_ADAPTERS");
    }
    if (onProviderStart !== undefined && typeof onProviderStart !== "function") {
        throw new TypeError("INVALID_IMAGE_PROVIDER_START_CALLBACK");
    }

    const activeProviders = registry.getActiveProviders()
        .filter(provider => provider && typeof provider.id === "string" &&
            typeof adapters[provider.id] === "function");

    if (activeProviders.length === 0) {
        throw makeError("IMAGE_GENERATION_PROVIDER_UNAVAILABLE", 503);
    }

    const attemptedProviderIds = [];
    let currentProvider = activeProviders[0];
    let providerStartSignalled = false;

    while (currentProvider) {
        attemptedProviderIds.push(currentProvider.id);

        try {
            if (signal?.aborted) {
                throw signal.reason || makeError("IMAGE_GENERATION_ABORTED", 409);
            }
            if (!providerStartSignalled) {
                if (onProviderStart) await onProviderStart();
                providerStartSignalled = true;
            }
            if (signal?.aborted) {
                throw signal.reason || makeError("IMAGE_GENERATION_ABORTED", 409);
            }

            const result = await adapters[currentProvider.id]({ signal });
            if (!result || !Buffer.isBuffer(result.buffer) || result.buffer.length === 0 ||
                typeof result.mimeType !== "string" || typeof result.extension !== "string") {
                throw makeError("IMAGE_GENERATION_OUTPUT_INVALID", 502);
            }

            return Object.freeze({ ...result, providerId: currentProvider.id });
        } catch (providerError) {
            // Cancellation is an instruction to stop this request, never a reason
            // to invoke another provider as an automatic fallback.
            if (signal?.aborted || providerError?.code === "IMAGE_GLOBAL_QUEUE_WORKER_LEASE_RENEWAL_FAILED" ||
                providerError?.code === "IMAGE_GENERATION_ABORTED") {
                throw providerError;
            }

            const nextProvider = registry.selectNextFallback(
                currentProvider.id,
                attemptedProviderIds,
                providerError
            );

            // A registry entry alone is not permission to call a provider: this
            // integration intentionally has adapters only for Cloudflare and Pollinations.
            if (!nextProvider || typeof adapters[nextProvider.id] !== "function") {
                throw providerError;
            }

            currentProvider = nextProvider;
        }
    }

    throw makeError("IMAGE_GENERATION_PROVIDER_UNAVAILABLE", 503);
}

module.exports = { executeImageProviderFallback };
