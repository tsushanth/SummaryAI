-- Feature use events (2026-12-26). Additive only. Safe to run more than once. Undo: ../rollbacks/054_feature_events_down.sql
--
-- activation_events               four more names, sent by the Android app through POST /api/activation/events:
--                                 todo_opened (To-dos screen shown), search_used (props.results = count),
--                                 ask_all_used (props.answered true/false), live_caption_started. Counts only: no query,
--                                 question, caption or to-do text.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.activation_events DROP CONSTRAINT IF EXISTS activation_events_name_check;
ALTER TABLE public.activation_events ADD CONSTRAINT activation_events_name_check CHECK (name IN (
    'landed', 'signup_started', 'signup_done', 'record_clicked', 'first_recording_started', 'first_recording_done',
    'summary_viewed', 'sample_viewed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step',
    'calendar_step', 'join_meeting_step', 'notif_sent', 'notif_failed',
    'todo_opened', 'search_used', 'ask_all_used', 'live_caption_started'));

COMMIT;
