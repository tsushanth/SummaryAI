-- Queue of meeting-bot media still to be deleted at Recall.ai (see backend/src/services/recallMediaDeletion.ts).
-- Additive and safe to run more than once. Undo: ../rollbacks/042_recall_media_deletions_down.sql.
-- 041 is taken by the open pull request #156.
--
-- Apply BEFORE deploying the code that uses it. Without this table a delete asks Recall.ai while the person waits, and is
-- refused (503, nothing deleted) when Recall.ai does not confirm.
--
-- Why a table of its own: deleting a meeting also deletes its bot_runs, which hold the only link to the media at Recall.ai.
-- No user id, title or content: a row is Recall's opaque bot id and the state of the deletion.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.recall_media_deletions (
    recall_bot_id   text PRIMARY KEY CHECK (recall_bot_id ~ '^[A-Za-z0-9_-]{1,100}$'),
    reason          text NOT NULL CHECK (reason IN ('recording_deleted', 'meeting_deleted')),
    -- The bot may still be in the call: ask it to leave before each attempt.
    stop_bot        boolean NOT NULL DEFAULT false,
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
    attempts        integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    -- A short class (IN_PROGRESS, HTTP_500, NETWORK), never a message from the provider.
    last_error      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    completed_at    timestamptz
);

CREATE INDEX IF NOT EXISTS recall_media_deletions_due_idx
    ON public.recall_media_deletions (next_attempt_at) WHERE status = 'pending';

-- Server only.
ALTER TABLE public.recall_media_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recall_media_deletions FROM anon, authenticated;

COMMIT;
