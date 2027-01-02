-- Undo of 053_notif_events.sql. Nothing to drop: activation_events keeps allowing notif_sent / notif_failed so that existing
-- rows stay valid. To stop the rows, deploy a backend without recordNotif (git revert of the PR that added it).
-- To also remove the rows: DELETE FROM public.activation_events WHERE name IN ('notif_sent', 'notif_failed');
SELECT 1;
