-- Push notice outcomes (2026-12-25). Additive only. Safe to run more than once. Undo: ../rollbacks/053_notif_events_down.sql
--
-- activation_events               two more names, written by the server for every push notice (services/pushNotifications.ts):
--                                 notif_sent (one device reached) and notif_failed (props.reason: no_token, token_lookup,
--                                 invalid_token, fcm_error, send_error, disabled, no_label). props.kind is the notice type
--                                 (summary_ready, bot_waiting_room). No token, title or text.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.activation_events DROP CONSTRAINT IF EXISTS activation_events_name_check;
ALTER TABLE public.activation_events ADD CONSTRAINT activation_events_name_check CHECK (name IN (
    'landed', 'signup_started', 'signup_done', 'record_clicked', 'first_recording_started', 'first_recording_done',
    'summary_viewed', 'sample_viewed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step',
    'calendar_step', 'join_meeting_step', 'notif_sent', 'notif_failed'));

COMMIT;
