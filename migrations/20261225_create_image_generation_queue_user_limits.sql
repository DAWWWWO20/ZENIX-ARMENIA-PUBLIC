-- ZENIX NOVA: provider daily-allocation blocks scoped to each authenticated user.
-- Apply manually after reviewing against the target Neon database.
-- This migration does not alter user plans, quotas, usage files, or existing image records.

CREATE TABLE IF NOT EXISTS public.zenix_image_generation_queue_user_limits (
    user_id VARCHAR(32) NOT NULL
        CHECK (user_id ~ '^USER_[0-9]{3,}$'),
    provider_id VARCHAR(64) NOT NULL
        CHECK (provider_id IN ('cloudflare_workers_ai')),
    blocked_until TIMESTAMPTZ NOT NULL,
    block_reason VARCHAR(100) NOT NULL
        CHECK (block_reason = 'DAILY_FREE_ALLOCATION_EXHAUSTED'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, provider_id)
);

CREATE INDEX IF NOT EXISTS zenix_image_generation_queue_user_limits_expiry_idx
    ON public.zenix_image_generation_queue_user_limits (blocked_until);

COMMENT ON TABLE public.zenix_image_generation_queue_user_limits IS
    'Per-user provider allocation cooldowns. A blocked user does not pause other users queue jobs.';
