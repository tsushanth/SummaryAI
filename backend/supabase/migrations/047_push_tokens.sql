-- Push notifications to the Android app (Firebase Cloud Messaging). First use: "your bot is waiting to be admitted".
-- push_tokens: one row per device token; the app uploads it after sign-in (POST /api/push-tokens) and removes it on
-- sign-out. A token that moves to another account is reassigned (primary key on token). Only the backend (service role)
-- reads or writes it: RLS is on with no policies.
-- bot_runs.waiting_room_push_at: claimed with `UPDATE ... WHERE waiting_room_push_at IS NULL`, so one push per bot run.
-- Additive only. Safe to run more than once. Undo: ../rollbacks/047_push_tokens_down.sql.
-- The backend works without it (no token is stored, no push is sent), so either may go first.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.push_tokens (
  token      text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform   text NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'web')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_tokens_user_id_idx ON public.push_tokens (user_id);
ALTER TABLE public.push_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_tokens FROM anon, authenticated;

ALTER TABLE public.bot_runs ADD COLUMN IF NOT EXISTS waiting_room_push_at timestamptz;

COMMIT;
