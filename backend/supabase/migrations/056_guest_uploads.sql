-- Guest first summary (2026-12-27). Additive only. Safe to run more than once. Undo: ../rollbacks/056_guest_uploads_down.sql
--
-- A fresh install may get ONE summary before it has an account (services/guestSummary.ts). Its recording is held by one
-- internal account (guest_settings.holder_user_id, an @example.com address that never signs in) and is deleted after 24 h
-- unless the person signs up, in which case the recording moves to their account.
--
-- guest_uploads   one row per device, ever (unique device_hash): the one-per-device rule lives here, not in the app.
--                 device_hash  sha256 of the app's own sha256 of the Android ID: no raw device id is stored.
--                 ip_hash      sha256 of the caller's IP, only for the per-IP daily limit; cleared when the guest content is
--                              deleted or claimed.
--                 token_hash   sha256 of the guest token the app holds (the app's only proof it owns the recording);
--                              cleared when claimed or deleted.
--                 recording_id the guest recording (owned by the holder until claimed).
--                 status       active (content on the server, <= 24 h), claimed (moved to claimed_by), deleted (24 h passed).
--                 outcome      summary | too_short | no_speech | failed: what the guest got, for counts only.
--                 Rows (hashes and timestamps only, no content) are purged 180 days after created_at.
-- guest_settings  key/value for the backend (holder_user_id).
-- Both tables: RLS on, no policies, no grants to anon/authenticated: only the backend (service role) reads or writes them.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.guest_uploads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_hash text NOT NULL,
    ip_hash text,
    token_hash text,
    recording_id uuid REFERENCES public.recordings(id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'claimed', 'deleted')),
    outcome text CHECK (outcome IS NULL OR outcome IN ('summary', 'too_short', 'no_speech', 'failed')),
    attempts integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_attempt_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    claimed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    claimed_at timestamptz,
    deleted_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS guest_uploads_device_hash_key ON public.guest_uploads (device_hash);
CREATE UNIQUE INDEX IF NOT EXISTS guest_uploads_token_hash_key ON public.guest_uploads (token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS guest_uploads_active_expiry_idx ON public.guest_uploads (expires_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS guest_uploads_last_attempt_idx ON public.guest_uploads (last_attempt_at);

CREATE TABLE IF NOT EXISTS public.guest_settings (
    key text PRIMARY KEY,
    value text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.guest_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_uploads FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.guest_settings FROM PUBLIC, anon, authenticated;

COMMIT;
