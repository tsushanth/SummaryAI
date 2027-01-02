-- Undo of 055_failure_counts.sql. Nothing to drop: activation_events keeps allowing the two names so that existing rows
-- stay valid. To stop the rows, deploy a backend without them in ACTIVATION_EVENT_NAMES (git revert of the PR).
-- To also remove the rows: DELETE FROM public.activation_events WHERE name IN ('live_caption_result', 'purchase_step');
SELECT 1;
