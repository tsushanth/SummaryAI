-- Undo of migrations/043_recordings_client_id.sql. Loses only the apps' ids; retries are then matched by file details again.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS public.recordings_user_client_recording_id_key;
ALTER TABLE public.recordings DROP COLUMN IF EXISTS client_recording_id;
COMMIT;
