# Funnel by install source, language and country (Android, web and backend; not iOS)

Status: built behind two switches that are both OFF. Nothing here is applied, deployed, released or switched on. No database change is needed
(see "Storage"). Read-only SQL: `docs/funnel-by-label-language-country.sql`.

Purpose: for the paid test (arm M: Russian-language users reached through Uzbekistan) and for organic traffic, show per install source label,
per app language and per country how far people get: first launch -> sign-in -> first recording or meeting joined -> first transcript in a
language other than English -> a recording on day +1 / days +1..+7.

## What already existed (checked in code and in the live database, SELECT only)

| Step | Where it was measured before | Gap |
|---|---|---|
| Listing visit, install | Play Console and bulk reports (per country and device language) | none to fix here |
| First launch | Firebase event `act_first_open` with sanitised utm_source/medium/campaign (the Play install referrer was already read once on first open, library `installreferrer:2.2` already in the app) | Firebase only, not readable by our tooling; a Google Ads install has no utm, so it was `none`; no language |
| Sign-in | Firebase `act_signup_done`; web `signup_done` in `activation_events` | Android sign-in not in the server table |
| First recording | server table `activation_events` (`first_recording_started`, `first_recording_done`, `record_clicked` steps) | no language, no link to an account: **all 65 real Android rows in production have `user_id` NULL** (the app sends no token with these steps) |
| Meeting joined | nothing | add |
| Transcript language | `recordings.language` (the detected language, written by the server from the speech-to-text result) and `meetings.transcription_language` (the chosen one) already exist | not tied to the funnel |
| Day-1 / day-7 return | **Firebase Analytics / GA4 retention** (automatic `first_open`, `session_start`, `user_engagement`; collection is on, nothing disables it). `FirebaseAnalyticsHelper.logAppOpen()` exists but is never called, and is not needed. Not verified live (no GA4 access from here) | nothing added. To segment GA4 retention by install label, register user property `install_label` (and `install_camp`) as a user-scoped custom dimension in GA4 (owner step). The SQL gives an activity proxy only |

Truth about `ACTIVATION_EVENTS_ENABLED`: **it is ON in production.** `docs/DEPLOYED.md` line ~203 (entry 2026-11-25, "Backend v62: configuration
only", sets `ACTIVATION_EVENTS_ENABLED=true`) is the later entry; line ~215 (entry 2026-11-24, v61) says it was not set at that time. They are two
dates, not a contradiction. Proof from code and data: `routes/activation.ts` returns 204 and writes nothing unless the variable is exactly `true`, and
production `activation_events` holds rows from 2026-11-26 to 2026-11-30 (web `landed` 16 real + 20 test, android 65 real + 94 test). The
database name check already allows `phone_step` (migration 032 applied).

## What was added

### Events and fields (closed values only)

| Event (platform android) | When | New props |
|---|---|---|
| `landed` | the install's first launch (once per install) | `kind` (fresh or update), `ui_lang`, and for a fresh install `ref` (label) and `camp` (campaign tag) |
| `signup_done` | first sign-in on this install | `method`, `ui_lang` |
| `record_clicked` with `step=join_meeting` | a meeting was joined (bot sent) | `rec_lang` (the transcription language picked: `auto` or a catalog code), `ui_lang` |
| every existing record step | unchanged | `ui_lang` added |
| account link: `POST /api/activation/attribution` | right after a sign-in, until the server accepted it | `utm_source`=label, `utm_medium`=`play_referrer`, `utm_campaign`=tag (only when listed), the install id, `platform`=android |

No new event name: all of `landed`, `signup_done`, `record_clicked` are already allowed by the server and by the database check constraint.
That is why no migration is needed.

* `ref` is one of `none organic invite share web ads other` (the label set of RiddleVerse PR #124, shared fixture format:
  `backend/test/fixtures/install-referrer-labels.json`, read by the Android test and the backend test).
* `camp` is `none` or a tag from a closed list, today only `exp100_m` (arm M). Add a tag in `CAMPAIGN_TAGS` (backend), `InstallLabels.CAMPAIGN_TAGS`
  (Android) and the fixture together.
* `ui_lang` is the app UI language as a base tag from the 27 base tags of `res/xml/locales_config.xml`, else `other`. A test keeps the backend list
  equal to that file.
* `rec_lang` is `auto` or one of the transcription catalog codes (`lib/transcriptionLanguage.ts`), else `other`.
* **Transcript language "used"** is not sent by the app: it is `recordings.language`, which the server already stores for every completed
  recording, for web and Android and for old builds. The SQL reads it (first completed recording after the first launch whose language base tag is
  not `en`).
* **Country**: not sent by the app, never read from the phone by this change, never taken from an address here. The SQL reads `profiles.country`
  of the linked account (PR #156 migration 041, filled by PR #157 behind `USER_COUNTRY_ENABLED`), `unknown` when not linked or not yet known.
  Why not stamp it on each event at insert, as first planned: the app's events are anonymous (`user_id` NULL in all 65 real rows), so the server
  has no profile to read at that moment. Stamping would need a token on every step; the link below does the same job once per install and keeps
  the steps anonymous.
* **Link**: the existing authenticated attribution endpoint stores `signup_attribution (user_id, anon_id, utm_*, platform)`, first write wins. It is
  the only place an install id meets an account. Limit: an account that already has an attribution row (for example it signed up on the web first) is
  not linked again, so that install counts as launched only.

### Closed-field rules on the server (`ACTIVATION_FUNNEL_FIELDS_ENABLED=true`)

`backend/src/services/activationEvents.ts`: `closeFunnelProps` and the android branch of `validateAttribution`. An unknown `ref`, `ui_lang` or
`rec_lang` is stored as `other` (an unknown `camp` as `none`), `kind` outside fresh/update is dropped, a client-sent `country` is always dropped,
region and case are folded (`pt-BR` -> `pt`), and the Android attribution row keeps only label, the fixed medium and a listed tag (no host, no path).
Flag off: events and attribution rows are stored exactly as before (tests pin this).

### Install referrer reader

The reader already exists (`PlayReferrerFetcher`, library 2.2). The change adds `InstallLabels.parse` (copy of the `InstallReferrerParser.sourceOf`
design from RiddleVerse #124, minus the RiddleVerse share rule, plus the campaign tag). The raw referrer string, a click id and any other value stay
in memory for the length of the call; only the label and the listed tag are kept or sent. The pre-existing Firebase first-open event still carries
the sanitised `utm_*` values it always did (unchanged; see "Privacy").

* New permission: **none from this change.** The merged debug manifest of this branch already lists
  `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE` (the permission for reading the Play install referrer). It comes from the
  Install Referrer library 2.2 that `app/build.gradle.kts` already depends on (that line is unchanged from `main`), and the app already reads the
  referrer on first open today. The source manifest gets no new line and no phone-state or location permission (a test asserts it). Data safety and
  privacy implication of that permission: none beyond what is already shipped; what is new is only that the label is now kept and sent (see Privacy).
* Only fresh installs get a label (`installKind` = fresh: this build was the install build). An old install that updated gets `kind=update` and no
  label; the SQL ignores those rows.
* An ad install through a Google App campaign may not carry `utm_campaign`; Play's referrer for such installs is Google's click data. `ads` is then
  recognised by `gclid` or `utm_medium=cpc`, and the arm is "country + label `ads`" as in the design study. The tag only appears if a tagged link is used.
  Not verified on a real install.

## Switches (both default OFF)

| Switch | Where | Off | On |
|---|---|---|---|
| `ACTIVATION_FUNNEL_FIELDS_ENABLED=true` | Fly secret, backend `summary-ai-backend` | stores props and attribution as sent (as today) | closes the fields as above |
| `-PfunnelFields=true` | Gradle property when building the Android release (`BuildConfig.FUNNEL_FIELDS_ENABLED`, same pattern as `-PvoiceActions=true`) | the app sends exactly what 1.7.19 sends | adds the fields, the first-launch row, the sign-in row, the join step and the account link |

`ACTIVATION_EVENTS_ENABLED` must stay `true` (it is). Setting a Fly secret restarts the machine: do it with no bot, coach session or call open.
The release lane must pass `-PfunnelFields=true` for the build that carries the experiment; without it the build is identical to today's.

## Deploy order

1. Merge this PR (or its backend part). Deploy the backend from `main` (no behaviour change: flag off).
2. Merge PR #156 and apply 041 (profile country) and PR #157, set `USER_COUNTRY_ENABLED=true` (phase 1) so countries accumulate. Phase 2 (address lookup)
   only after the privacy text for it is live. The funnel works without it; the country column is `unknown` until then.
3. Privacy page wording live (below). Google Play Data safety: no new type expected (below).
4. `flyctl secrets set ACTIVATION_FUNNEL_FIELDS_ENABLED=true -a summary-ai-backend`.
5. Release an Android build made with `-PfunnelFields=true` (staged rollout; 1.7.19 at 100% first, per the experiment gates). Do NOT bump the version in this PR; the release session does.
6. Run `docs/funnel-by-label-language-country.sql`. Register `install_label` and `install_camp` in GA4 for retention.
Rollback: unset the Fly secret (fields stored as sent again) and ship a build without the flag. No data to undo: `props` is a JSON column.

## Storage (why no migration)

`activation_events.props` is `jsonb`, `signup_attribution` already has `anon_id`, `utm_source`, `utm_medium`, `utm_campaign`, `platform`. Production's
check constraint on `name` already lists `landed`, `signup_done`, `record_clicked`. A test pins that the allowed event names did not change. If a
dedicated column or index is wanted later it is a new migration (042 or higher; 041 is #156's); not needed for the volumes here (hundreds of rows).
The release-time migration list is therefore empty, and there is no rollback file because nothing is applied.

## Privacy: wording that has to change before the build ships (live pages NOT edited)

Read: `web/src/app/privacy/page.tsx` (last updated 2026-11-27) and the Play Data safety export of 2026-11-27 (`meetingmind-release-1.7.18/datasafety-1127.csv`).

1. **A sentence becomes untrue.** The "Android app steps" bullet says the steps "are not linked to your account". With the account link they are linked once
   a person signs in. Proposed replacement:
   > Android app steps: The Android app also sends a few steps to our server (first launch, sign-in, record tapped, microphone allowed or not, recording started, a meeting joined, held back as too short or silent, upload finished or failed). They carry a random identifier created on your phone, the app version and the language of the app. After you sign in, that identifier is linked to your account, together with the install category described below. They hold no audio, text or file names.
2. **Install source (new).** The page does not mention the Play install referrer at all, although the app already reads it today (and keeps sanitised
   `utm_*` values in Firebase). Proposed:
   > Install source: When you open the app for the first time after installing it from Google Play, we read the install referrer that Google Play provides. We keep only a one-word category (for example search on Google Play, a link, or an advertisement) and, for our own advertising tests, a campaign name from a short fixed list. We do not keep the referrer text or any advertising click identifier.
3. **Transcription language (new).** One clause in the same bullet list: "the language you choose for a meeting's transcript". The detected language of a
   recording is already part of the recording's data (processing) and needs nothing new.
4. **Country** is covered by the text proposed in `docs/USER_COUNTRY.md` (PR #156). That text must be live first, because this funnel reads the account
   country; without it the SQL shows `unknown`.
5. Pre-existing gap, for the owner's information: the Firebase first-open event carries the sanitised `utm_source`, `utm_medium`, `utm_campaign`
   (up to 100 characters each, characters outside letters, digits and a few signs replaced). With a normal Play link these are short campaign names, but an arbitrary link could put free text
   there. Unchanged by this PR. A small follow-up could send the closed label instead of the raw values; it was not done here because it would change the old event.

**Play Data safety** (export 2026-11-27): already declares App activity / App interactions (collected and shared; purposes analytics, advertising),
Device or other IDs (collected and shared; analytics, advertising), Approximate location (collected and shared; app functionality, analytics,
advertising), crash logs and diagnostics. The new fields are an install category, a language and a country on data already in those types, and the
install id was already a device identifier. **No new data type and no new permission, so no change expected.** Not verified: how Google would classify
an install category; if the owner wants certainty, ask Play support. Because the link makes the app steps "linked to the user" in plain words, the
privacy page must say so (item 1); the form itself has no linked/unlinked question.

## Tests

* Backend `test/activation-funnel-fields.test.ts` (25): closed lists equal the fixture and the app locale file, flag-off identity (events and attribution
  as before), flag-on closing, `country` never accepted, router wiring, the real default reads the environment, no address or user agent read, event names unchanged.
* Backend `test/funnel-sql.test.ts` (8, local Postgres, skipped without one): every step count, cell minimum 5 and the folded row, test and update installs and
  other platforms left out, country from the profile only, d1/d7 bases, read-only.
* Android `FunnelFieldsTest`: every case of the shared fixture (label and campaign), flag-off first launch and sign-in exactly as before, fresh versus update,
  nothing raw in what is sent, the account link body, steps carry the language only when asked, no new permission.
* Mutation checks and results: see the PR description.

## Not verified

* Nothing ran on a real phone, a real Play install, Firebase, GA4 or a Fly machine. What a Google App campaign puts in the install referrer is unknown.
* The attribution call right after sign-in is not retried later in the session; a sign-in that happens before the first-launch referrer read finished
  (up to 8 s) has no label to send and the install stays unlinked.
* The Android funnel for people who updated from an old build is out of the cohort on purpose.
* GA4 retention by label needs the user property registered as a custom dimension.
