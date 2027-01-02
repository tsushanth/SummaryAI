-- MeetingMind Android funnel by install source label x app language x country. READ-ONLY (one SELECT). Run in the Supabase SQL
-- editor or with psql. Design, flags and limits: docs/FUNNEL_BY_LANGUAGE.md.
--
-- Needs: migration 027 (activation_events, signup_attribution), 039 (public.test_accounts()), 041 from PR #156 (profiles.country; without
-- it, replace "p.country" below by 'unknown'). Needs an app build with the funnel fields on (ACTIVATION_FUNNEL_FIELDS) and the backend flag
-- ACTIVATION_FUNNEL_FIELDS_ENABLED=true, otherwise there are no 'landed' rows with a label.
--
-- Unit = one install (the random id the app made for itself), counted from its first launch on a fresh install. Steps, each also
-- counted inside the cell:
--   launched     the app's first-launch row ('landed', platform android, kind fresh)
--   signed_in    the app linked this install to an account after sign-in (signup_attribution, first write wins). Installs whose
--                account was already linked from the web are not linked again, so they stay "launched" only.
--   first_action a recording started or a meeting was joined ('first_recording_started', or 'record_clicked' with step 'join_meeting')
--   non_en       the account has a completed recording after the first launch whose detected language is not English
--                (recordings.language, written by the server from the speech-to-text result; not from the app)
--   d1, d7       the account made a recording on calendar day +1, or on days +1..+7 (UTC), after the first launch. This is ACTIVITY, not
--                an app open: someone who opens the app and records nothing does not count. App opens are in Firebase Analytics (GA4).
--                d1_base / d7_base = installs old enough to have had the chance (2 and 8 days). Divide d1 by d1_base, not by launched.
-- Country is the account's profiles.country (best source we have; see docs/USER_COUNTRY.md), 'unknown' when the install was never linked
-- or the profile has none yet. It is never taken from the events and never from an address.
--
-- Our own and automated accounts are removed (test_accounts()); test installs already have another platform name (android_test).
-- Privacy: a cell is shown only with at least 5 installs launched; the rest are folded into one row, shown only if it holds at least 5.
-- Change the date below to start the window.

WITH params AS (SELECT timestamptz '2026-12-01 00:00:00+00' AS since),
installs AS (
    SELECT DISTINCT ON (e.anon_id)
           e.anon_id,
           e.created_at AS landed_at,
           coalesce(e.props->>'ref', 'unlabelled')    AS label,
           coalesce(e.props->>'camp', 'none')         AS camp,
           coalesce(e.props->>'ui_lang', 'unknown')   AS ui_lang
      FROM public.activation_events e, params
     WHERE e.platform = 'android'
       AND e.name = 'landed'
       AND e.props->>'kind' = 'fresh'
       AND coalesce(e.props->>'test', 'false') <> 'true'
       AND e.created_at >= params.since
     ORDER BY e.anon_id, e.created_at
), linked AS (
    SELECT DISTINCT ON (a.anon_id) a.anon_id, a.user_id
      FROM public.signup_attribution a
     WHERE a.platform = 'android' AND a.anon_id IS NOT NULL
     ORDER BY a.anon_id, a.created_at
), people AS (
    SELECT i.*, l.user_id, coalesce(p.country, 'unknown') AS country
      FROM installs i
      LEFT JOIN linked l ON l.anon_id = i.anon_id
      LEFT JOIN public.profiles p ON p.id = l.user_id
     WHERE l.user_id IS NULL OR l.user_id NOT IN (SELECT t.user_id FROM public.test_accounts() t)
), steps AS (
    SELECT pe.*,
           (pe.user_id IS NOT NULL) AS signed_in,
           EXISTS (SELECT 1 FROM public.activation_events e
                    WHERE e.anon_id = pe.anon_id AND e.platform = 'android'
                      AND (e.name = 'first_recording_started' OR (e.name = 'record_clicked' AND e.props->>'step' = 'join_meeting'))
                      AND coalesce(e.props->>'test', 'false') <> 'true') AS first_action,
           EXISTS (SELECT 1 FROM public.recordings r
                    WHERE r.user_id = pe.user_id AND r.status = 'completed' AND r.created_at >= pe.landed_at
                      AND r.language IS NOT NULL AND split_part(lower(r.language), '-', 1) <> 'en') AS non_en,
           (pe.landed_at <= now() - interval '2 days') AS d1_base,
           EXISTS (SELECT 1 FROM public.recordings r
                    WHERE r.user_id = pe.user_id AND r.status = 'completed'
                      AND (r.created_at AT TIME ZONE 'UTC')::date = (pe.landed_at AT TIME ZONE 'UTC')::date + 1) AS d1,
           (pe.landed_at <= now() - interval '8 days') AS d7_base,
           EXISTS (SELECT 1 FROM public.recordings r
                    WHERE r.user_id = pe.user_id AND r.status = 'completed'
                      AND (r.created_at AT TIME ZONE 'UTC')::date BETWEEN (pe.landed_at AT TIME ZONE 'UTC')::date + 1
                                                                      AND (pe.landed_at AT TIME ZONE 'UTC')::date + 7) AS d7
      FROM people pe
), cells AS (
    SELECT label, camp, ui_lang, country,
           count(*)                                    AS launched,
           count(*) FILTER (WHERE signed_in)           AS signed_in,
           count(*) FILTER (WHERE first_action)        AS first_action,
           count(*) FILTER (WHERE non_en)              AS non_en,
           count(*) FILTER (WHERE d1_base)             AS d1_base,
           count(*) FILTER (WHERE d1_base AND d1)      AS d1,
           count(*) FILTER (WHERE d7_base)             AS d7_base,
           count(*) FILTER (WHERE d7_base AND d7)      AS d7
      FROM steps GROUP BY label, camp, ui_lang, country
)
SELECT label, camp, ui_lang, country, launched, signed_in, first_action, non_en, d1_base, d1, d7_base, d7
  FROM cells WHERE launched >= 5
UNION ALL
SELECT 'other (under 5 each)', 'other', 'other', 'other',
       sum(launched), sum(signed_in), sum(first_action), sum(non_en), sum(d1_base), sum(d1), sum(d7_base), sum(d7)
  FROM cells WHERE launched < 5 HAVING sum(launched) >= 5
ORDER BY launched DESC, label, camp, ui_lang, country;
