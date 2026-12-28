-- ZENIX NOVA Phase 15: persistent shared Pollinations Classic cooldown.
-- Adds one provider-specific timestamp to the existing singleton queue state.
-- Does not change user quotas, plans, usage files, request rows, or existing user data.

ALTER TABLE public.zenix_image_generation_queue_state
    ADD COLUMN IF NOT EXISTS pollinations_next_allowed_at TIMESTAMPTZ NULL;
