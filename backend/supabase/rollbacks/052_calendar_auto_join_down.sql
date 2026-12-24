-- Undo of 052_calendar_auto_join.sql. Deploy a backend without calendar auto-join first (the callback writes the column).
-- Meetings already queued keep their bots; cancel them in the app or set meetings.auto_join false first if that is wanted.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.calendar_connections DROP COLUMN IF EXISTS auto_join;
-- activation_events keeps allowing the two names so that existing rows stay valid.
COMMIT;
