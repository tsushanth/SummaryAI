-- The paid bot plan (services/botPlan.ts) and its step counts. NOT applied to any project; apply by hand after review, before
-- BOT_PLAN_ENABLED or NEXT_MEETING_PROMPT_ENABLED is switched on. Safe to run more than once. Requires 032 (event names).
-- 041 belongs to the open PR #156; 042 and 043 are applied. None of them depends on this one or the other way round.
-- Undo: ../rollbacks/044_bot_plan_down.sql
--
-- bot_plan_purchases   one Google Play subscription per account, as Google last described it. A token can belong to one account
--                      only (token_hash). Server only: it holds purchase tokens.
-- activation_events    two more names: bot_plan_step and next_meeting_step.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.bot_plan_purchases (
    user_id        uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    product_id     text NOT NULL,
    token_hash     text NOT NULL UNIQUE,
    purchase_token text NOT NULL,
    state          text NOT NULL,
    expires_at     timestamptz NOT NULL,
    checked_at     timestamptz NOT NULL DEFAULT now(),
    created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bot_plan_purchases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_plan_purchases FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bot_plan_purchases TO service_role;

ALTER TABLE public.activation_events DROP CONSTRAINT IF EXISTS activation_events_name_check;
ALTER TABLE public.activation_events ADD CONSTRAINT activation_events_name_check CHECK (name IN (
    'landed', 'signup_started', 'signup_done', 'record_clicked', 'first_recording_started', 'first_recording_done',
    'summary_viewed', 'sample_viewed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step'));

COMMIT;
