-- Undo 056_guest_uploads. Run only after the backend no longer serves /api/guest (GUEST_SUMMARY_ENABLED=false or an
-- older release), and after every active guest recording was deleted or claimed: dropping the tables forgets which
-- recordings are guest ones (they stay owned by the holder account and must then be deleted by hand).

BEGIN;
DROP TABLE IF EXISTS public.guest_uploads;
DROP TABLE IF EXISTS public.guest_settings;
COMMIT;
