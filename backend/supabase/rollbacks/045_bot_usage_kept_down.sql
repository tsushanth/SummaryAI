-- Undo of migrations/045_bot_usage_kept.sql. Roll the backend back first. The kept minutes stop counting.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.bot_usage_kept;
COMMIT;
