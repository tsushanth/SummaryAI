-- Rollback for migrations/041_profile_country.sql: removes the three profile columns and their checks.
-- The country values are lost (they can be recomputed once the feature runs again). Turn USER_COUNTRY_ENABLED off first;
-- with the columns gone the backend only pauses for 15 minutes at a time and logs one line per pause.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_country_format;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_country_source_values;
ALTER TABLE public.profiles
    DROP COLUMN IF EXISTS country,
    DROP COLUMN IF EXISTS country_source,
    DROP COLUMN IF EXISTS country_updated_at;

COMMIT;
