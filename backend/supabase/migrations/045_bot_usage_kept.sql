-- Bot time of deleted meetings (services/botUsageCap.ts, keepBotUsage). Deleting a meeting deletes its bot_runs, and with them the
-- minutes the bot already spent; only the account and the start and end of the time in the call stay, so that they still count.
-- No title, people, audio or text. Additive and safe to run more than once. Undo: ../rollbacks/045_bot_usage_kept_down.sql.
--
-- Apply BEFORE deploying the code that uses it. Without it a meeting is still deleted, and its minutes stop counting (as before).
-- Deleting the account removes these rows (explicitly in the purge, and by the foreign key).

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.bot_usage_kept (
    -- The id of the deleted run: opaque, and what keeps one call from being counted twice.
    run_id    uuid PRIMARY KEY,
    user_id   uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    joined_at timestamptz NOT NULL,
    left_at   timestamptz NOT NULL,
    CHECK (left_at >= joined_at)
);
CREATE INDEX IF NOT EXISTS bot_usage_kept_user_idx ON public.bot_usage_kept (user_id, joined_at);

-- Server only.
ALTER TABLE public.bot_usage_kept ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_usage_kept FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bot_usage_kept TO service_role;

COMMIT;
