-- The app's own id for a recording, so that a repeated upload attempt finds the row of the first one
-- (backend/src/services/uploadAttempts.ts). Additive and safe to run more than once.
-- Undo: ../rollbacks/043_recordings_client_id_down.sql. 041 and 042 are taken by open pull requests (#156, #209).
--
-- The backend works with and without this column, so either may be deployed first. Existing rows keep NULL.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.recordings ADD COLUMN IF NOT EXISTS client_recording_id text;

-- One row per recording and person, also when two attempts arrive at the same moment.
CREATE UNIQUE INDEX IF NOT EXISTS recordings_user_client_recording_id_key
    ON public.recordings (user_id, client_recording_id) WHERE client_recording_id IS NOT NULL;

COMMIT;
