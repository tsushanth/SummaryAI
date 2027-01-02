-- Win-back offer (developer-determined Google Play offer "winback14": 14 days free on the bot plan, then the normal price).
-- offer_grants: one row per account and offer, written the first time the backend scores an account as tagged
-- (GET /api/offers/winback). arm 'offer' may be shown the offer; arm 'holdout' (25%, by a hash of the account id) is
-- scored and recorded but never shown it. force_eligible is set by hand for test accounts only.
-- offer_events: what happened (holdout, offer_shown, offer_clicked, offer_accepted, offer_dismissed, purchase_failed,
-- offer_started = Google Play's own answer showed a purchase with offer winback14).
-- Only the backend (service role) reads or writes them: RLS is on with no policies.
-- Additive only. Safe to run more than once. Undo: ../rollbacks/051_winback_offer_down.sql.
-- The backend works without it (nobody is eligible), so either may go first.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.offer_grants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  offer_tag         text NOT NULL,
  arm               text NOT NULL CHECK (arm IN ('offer', 'holdout')),
  first_scored_at   timestamptz NOT NULL DEFAULT now(),
  first_shown_at    timestamptz,
  last_shown_at     timestamptz,
  shown_count       integer NOT NULL DEFAULT 0,
  accepted_at       timestamptz,
  purchase_offer_id text,
  force_eligible    boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, offer_tag)
);
CREATE INDEX IF NOT EXISTS offer_grants_first_shown_idx ON public.offer_grants (offer_tag, first_shown_at);
ALTER TABLE public.offer_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offer_grants FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.offer_events (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  offer_tag  text NOT NULL,
  arm        text NOT NULL CHECK (arm IN ('offer', 'holdout')),
  event      text NOT NULL CHECK (event IN ('holdout', 'offer_shown', 'offer_clicked', 'offer_accepted', 'offer_dismissed', 'purchase_failed', 'offer_started')),
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS offer_events_user_idx ON public.offer_events (user_id, created_at);
CREATE INDEX IF NOT EXISTS offer_events_tag_event_idx ON public.offer_events (offer_tag, event, created_at);
ALTER TABLE public.offer_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.offer_events FROM anon, authenticated;

COMMIT;
