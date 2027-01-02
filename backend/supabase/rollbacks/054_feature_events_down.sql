-- Undo of 054_feature_events.sql. Nothing to drop: activation_events keeps allowing the four feature names so that existing
-- rows stay valid. To stop the rows, deploy a backend without them in ACTIVATION_EVENT_NAMES (git revert of the PR).
-- To also remove the rows: DELETE FROM public.activation_events WHERE name IN ('todo_opened', 'search_used', 'ask_all_used', 'live_caption_started');
SELECT 1;
