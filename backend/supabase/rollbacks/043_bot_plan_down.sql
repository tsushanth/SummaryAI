-- Undo of 043_bot_plan.sql. Switch BOT_PLAN_ENABLED off first. This forgets who bought the plan: buyers fall back to the free
-- minutes until the app sends their purchase again (after 043 is applied again). Subscriptions keep running at Google Play.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS public.bot_plan_purchases;
-- activation_events keeps allowing the two names so that existing rows stay valid.
COMMIT;
