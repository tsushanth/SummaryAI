-- handle_new_user() is the AFTER INSERT trigger on auth.users (on_auth_user_created) that creates the public.profiles
-- row. It is SECURITY DEFINER and lives in the exposed public schema, so PostgREST published it as
-- /rest/v1/rpc/handle_new_user and anon/authenticated could call it (Supabase advisors 0028/0029). No client calls it:
-- web, Android and backend were checked on 2026-12-18. A trigger runs without the caller needing EXECUTE, so revoking
-- it does not affect sign-up. Its body only names public.profiles and NEW.*, so search_path is pinned to ''
-- (advisor 0011). Safe to run more than once. Undo: ../rollbacks/048_handle_new_user_lockdown_down.sql.

BEGIN;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.handle_new_user() SET search_path = '';
COMMIT;
