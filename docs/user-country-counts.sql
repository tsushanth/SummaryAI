-- Real users by country, without exposing anyone: every cell shown has at least 5 people; smaller cells are folded into
-- one 'other (under 5 each)' row, which itself is shown only when it holds at least 5. Read-only. Run in the Supabase SQL
-- editor or with psql. Needs migration 041 (country columns) and 039 (public.test_accounts()).
--
-- "Real" = every account that public.test_accounts() does not list (our own, review, robot and Google-network accounts).
-- country_source says how sure we are: sim, network and header are the user's own phone or a CDN; ip is where the phone was
-- connecting from (a VPN shows the VPN's country); region is only the phone's language setting (low confidence).
-- Change 'week' to 'day' or 'month' in the three queries below; per-day cells are usually under 5, so they fold into 'other'.

-- 1. All real accounts by country now (a snapshot, not a per-day count).
WITH real AS (
    SELECT coalesce(p.country, 'unknown') AS country
      FROM public.profiles p
     WHERE p.id NOT IN (SELECT user_id FROM public.test_accounts())
), cells AS (
    SELECT country, count(*) AS n FROM real GROUP BY country
)
SELECT country, n FROM cells WHERE n >= 5
UNION ALL
SELECT 'other (under 5 each)', sum(n)::bigint FROM cells WHERE n < 5 HAVING sum(n) >= 5
ORDER BY 2 DESC;

-- 2. New real accounts per week by country.
WITH real AS (
    SELECT date_trunc('week', p.created_at)::date AS period, coalesce(p.country, 'unknown') AS country
      FROM public.profiles p
     WHERE p.id NOT IN (SELECT user_id FROM public.test_accounts())
), cells AS (
    SELECT period, country, count(*) AS n FROM real GROUP BY period, country
)
SELECT period, country, n FROM cells WHERE n >= 5
UNION ALL
SELECT period, 'other (under 5 each)', sum(n)::bigint FROM cells WHERE n < 5 GROUP BY period HAVING sum(n) >= 5
ORDER BY 1 DESC, 3 DESC;

-- 3. Real users who made a recording, per week by country (distinct people, not recordings).
WITH real AS (
    SELECT date_trunc('week', r.created_at)::date AS period, coalesce(p.country, 'unknown') AS country, r.user_id
      FROM public.recordings r
      JOIN public.profiles p ON p.id = r.user_id
     WHERE r.user_id NOT IN (SELECT user_id FROM public.test_accounts())
), cells AS (
    SELECT period, country, count(DISTINCT user_id) AS n FROM real GROUP BY period, country
)
SELECT period, country, n FROM cells WHERE n >= 5
UNION ALL
SELECT period, 'other (under 5 each)', sum(n)::bigint FROM cells WHERE n < 5 GROUP BY period HAVING sum(n) >= 5
ORDER BY 1 DESC, 3 DESC;

-- 4. How sure we are: accounts by country source (no country column here, so a small count is fine).
SELECT coalesce(p.country_source, 'none yet') AS source, count(*) AS accounts
  FROM public.profiles p
 WHERE p.id NOT IN (SELECT user_id FROM public.test_accounts())
 GROUP BY 1
HAVING count(*) >= 5
 ORDER BY 2 DESC;
