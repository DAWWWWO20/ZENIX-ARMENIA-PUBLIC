-- ZENIX NOVA: shared image-generation queue and Cloudflare allocation gate.
-- Apply manually only after reviewing this migration against the target Neon database.
-- This migration does not alter user quotas, usage files, or existing user data.

CREATE TABLE IF NOT EXISTS public.zenix_image_generation_queue_state (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    global_blocked_until TIMESTAMPTZ NULL,
    global_block_reason VARCHAR(100) NULL,
    active_request_id UUID NULL,
    active_lease_owner UUID NULL,
    active_lease_expires_at TIMESTAMPTZ NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT zenix_image_generation_queue_state_active_pair_check
        CHECK (
            (active_request_id IS NULL AND active_lease_owner IS NULL AND active_lease_expires_at IS NULL)
            OR
            (active_request_id IS NOT NULL AND active_lease_owner IS NOT NULL AND active_lease_expires_at IS NOT NULL)
        )
);

INSERT INTO public.zenix_image_generation_queue_state (singleton_id)
VALUES (1)
ON CONFLICT (singleton_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.zenix_image_generation_queue (
    queue_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id UUID NOT NULL UNIQUE,
    user_id VARCHAR(32) NOT NULL CHECK (user_id ~ '^USER_[0-9]{3,}$'),
    chat_id UUID NOT NULL,
    prompt_hash CHAR(64) NOT NULL CHECK (prompt_hash ~ '^[0-9a-f]{64}$'),
    prompt_ciphertext TEXT NOT NULL,
    prompt_iv VARCHAR(64) NOT NULL,
    prompt_tag VARCHAR(64) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
        CHECK (status IN ('QUEUED', 'CLAIMED', 'PROVIDER_STARTED', 'COMPLETED', 'FAILED', 'RECOVERY_REQUIRED')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    error_code VARCHAR(100) NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    started_at TIMESTAMPTZ NULL,
    completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS zenix_image_generation_queue_ready_idx
    ON public.zenix_image_generation_queue (status, queue_id)
    WHERE status = 'QUEUED';

CREATE INDEX IF NOT EXISTS zenix_image_generation_queue_user_ready_idx
    ON public.zenix_image_generation_queue (user_id, queue_id)
    WHERE status = 'QUEUED';

CREATE TABLE IF NOT EXISTS public.zenix_image_generation_queue_fairness (
    user_id VARCHAR(32) PRIMARY KEY CHECK (user_id ~ '^USER_[0-9]{3,}$'),
    last_dispatched_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    dispatch_count BIGINT NOT NULL DEFAULT 0 CHECK (dispatch_count >= 0)
);
