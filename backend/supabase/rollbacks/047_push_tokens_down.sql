BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.bot_runs DROP COLUMN IF EXISTS waiting_room_push_at;
DROP TABLE IF EXISTS public.push_tokens;
COMMIT;
