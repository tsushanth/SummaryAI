-- Rollback for migrations/048_handle_new_user_lockdown.sql: restores the grants and the unset search_path.
BEGIN;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO PUBLIC, anon, authenticated;
ALTER FUNCTION public.handle_new_user() RESET search_path;
COMMIT;
