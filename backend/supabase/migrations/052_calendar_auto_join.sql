-- Calendar auto-join (2026-12-23). Additive only. Safe to run more than once. Undo: ../rollbacks/052_calendar_auto_join_down.sql
--
-- calendar_connections.auto_join  The bot joins every upcoming video meeting imported from this calendar. Existing rows keep
--                                 false (nobody gets a bot they did not ask for); the OAuth callback sets true for a NEW
--                                 connection, and the apps show and change it (PATCH /api/calendar/connections/:provider).
-- activation_events               two more names: calendar_step (calendar connect, sync and auto-join outcomes) and
--                                 join_meeting_step (the Join Meeting screen funnel).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.calendar_connections ADD COLUMN IF NOT EXISTS auto_join boolean NOT NULL DEFAULT false;

ALTER TABLE public.activation_events DROP CONSTRAINT IF EXISTS activation_events_name_check;
ALTER TABLE public.activation_events ADD CONSTRAINT activation_events_name_check CHECK (name IN (
    'landed', 'signup_started', 'signup_done', 'record_clicked', 'first_recording_started', 'first_recording_done',
    'summary_viewed', 'sample_viewed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step',
    'calendar_step', 'join_meeting_step'));

COMMIT;
