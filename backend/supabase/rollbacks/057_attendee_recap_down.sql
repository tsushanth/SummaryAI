-- Undo 057_attendee_recap. Run only while ATTENDEE_RECAP_ENABLED / ATTENDEE_RECAP_TESTER_IDS are unset.
-- Dropping attendee_recap_optouts forgets who unsubscribed: export it first if recaps may ever be switched back on.

BEGIN;
DROP TABLE IF EXISTS public.attendee_recap_sends;
DROP TABLE IF EXISTS public.attendee_recap_runs;
DROP TABLE IF EXISTS public.attendee_recap_optouts;
COMMIT;
