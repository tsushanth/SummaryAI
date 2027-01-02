-- Failure counts (2026-12-26). Additive only. Safe to run more than once. Undo: ../rollbacks/055_failure_counts_down.sql
--
-- activation_events               two more names, sent by the Android app through POST /api/activation/events:
--                                 live_caption_result (props.got_text true/false, props.error = fixed bucket, one row per
--                                 caption session) and purchase_step (props.step ok|fail, props.reason cancelled|error|pending).
--                                 Counts only: no caption text, product, token or account.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.activation_events DROP CONSTRAINT IF EXISTS activation_events_name_check;
ALTER TABLE public.activation_events ADD CONSTRAINT activation_events_name_check CHECK (name IN (
    'landed', 'signup_started', 'signup_done', 'record_clicked', 'first_recording_started', 'first_recording_done',
    'summary_viewed', 'sample_viewed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step',
    'calendar_step', 'join_meeting_step', 'notif_sent', 'notif_failed',
    'todo_opened', 'search_used', 'ask_all_used', 'live_caption_started',
    'live_caption_result', 'purchase_step'));

COMMIT;
