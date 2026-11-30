-- Coarse country on the profile, so we can tell where real users are (see docs/USER_COUNTRY.md).
-- NOT applied to any project; apply manually after review (ask session -af). Safe to run more than once.
-- Rollback: backend/supabase/rollbacks/041_profile_country_down.sql
--
-- profiles.country            ISO 3166-1 alpha-2, upper case ('RU'). Never an address, a city or a coordinate.
-- profiles.country_source     where it came from: header | sim | network | ip | region (best first; region is low confidence).
-- profiles.country_updated_at when the stored country or source last changed (not when it was last seen).
--
-- The backend fills these only when USER_COUNTRY_ENABLED=true (off by default) and works before this is applied: it reads
-- the columns, is told they do not exist, pauses for 15 minutes and tries again, with no effect on any request.
--
-- Access: a signed-in user may change only the profile columns granted in 031_client_write_lockdown.sql. These new columns
-- are not in that list, so they are server-written (service role) and read-only for the user's own row.
-- Adding nullable columns without a default is a metadata change: no table rewrite and no long lock.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS country text,
    ADD COLUMN IF NOT EXISTS country_source text,
    ADD COLUMN IF NOT EXISTS country_updated_at timestamptz;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_country_format' AND conrelid = 'public.profiles'::regclass) THEN
        ALTER TABLE public.profiles ADD CONSTRAINT profiles_country_format CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_country_source_values' AND conrelid = 'public.profiles'::regclass) THEN
        ALTER TABLE public.profiles ADD CONSTRAINT profiles_country_source_values
            CHECK (country_source IS NULL OR country_source IN ('header', 'sim', 'network', 'ip', 'region'));
    END IF;
END $$;

COMMENT ON COLUMN public.profiles.country IS 'ISO 3166-1 alpha-2 country of the user, set by the backend (USER_COUNTRY_ENABLED). No IP address or city is stored.';
COMMENT ON COLUMN public.profiles.country_source IS 'header | sim | network | ip | region. region (phone language setting) is low confidence.';

COMMIT;
