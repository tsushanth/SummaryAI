# What is deployed

Newest first. Parity rule: what runs in production is on `main` (tree compared for the deployed paths). The live site meetingmind.org runs on Fly (`meeting-mind-web`); `web/deploy.sh` (Cloud Run) is not what serves it. Deploys are `fly deploy --remote-only` from a clean checkout of `origin/main`.

| Component | Fly app | Release | Image | Built from | Date |
|---|---|---|---|---|---|
| Backend (`backend/`, summary-ai-backend.fly.dev) | `summary-ai-backend` | v81 | `registry.fly.io/summary-ai-backend:deployment-01M8FXEAXFBGV1JXTDTJ72MJJ9` | `origin/main` at `8590ff1` (#150; `backend/` tree `5ac5af9dca46b0980c7b56b766f7de055df952f9`) | 2026-11-28 (UTC) |
| Web (`web/`, meetingmind.org) | `meeting-mind-web` | v49 | `registry.fly.io/meeting-mind-web:deployment-01M8JAZABJBNDT4VRMYR9GV66W` | `origin/main` at `e897297` (#149, deployed by the web-deploy workflow; `web/` tree `4a309290608f5817afcc9d1a5b5175aeac401201`) | 2026-11-29 (UTC) |

## 2026-11-28 Web AI Coach (#149): web v49
- The web app now has the AI Coach that Android has: a switch on the join form with sessions left (free sessions claimed when the form opens; no web purchase), a tips panel on the meeting and recording pages, reconnect, Stop, credit-returned messages. Web only: no backend, database, secret or Fly config change. It calls the existing `/api/coaching` routes (credits, claim-free, sessions, stream, end, recordings/:id/session) of the MeetingMind backend, which since backend v81 answers 5xx when the database cannot answer; the web retries those. It is unrelated to the Calldesk live coach.
- Deployed by the web-deploy workflow on the merge (run 46206117032): tests, health baseline, deploy, 90 s settle and 5 health checks all passed. Checked afterwards: `/`, `/auth`, `/terms`, `/privacy` answer 200; `/meetings` redirects to `/auth` signed out; backend `/health` 200.
- Checks before the merge (rebased on `ec131b5`): web 280 tests passing, `tsc --noEmit` clean, `next build` succeeds; no secret in the client bundle (only the public API URL and Supabase publishable key). `next lint` is not configured in this repo (it asks to create a config), so there is no lint result.
- NOT verified: a real signed-in session against the production backend, a live meeting with the web coach, long-lived streaming through the production proxy, Safari and Firefox. Ended reasons `bot_not_in_meeting`, `ended_too_soon` and `no_suggestions` show the generic "AI Coach has ended." (same as Android).
- Rollback: `flyctl deploy -a meeting-mind-web --image registry.fly.io/meeting-mind-web:deployment-01M8FRPN55VWW76VDD8TM76XGH` (v48), then revert #149 on `main`, otherwise the next web change redeploys it.

## 2026-11-27 AI Coach failures answered as failures (#150): backend v81
- A stop that cannot close the session, and a database error during a coach lookup or credit read, now answer 500 so the app and web retry; 404 stays for missing sessions or recordings.
- Checks: backend 1712 tests; local server with a real database and rights removed answered 500. Deployed from a clean checkout of `origin/main` with nothing open; detailed health healthy. No migration or secret change. Rollback: image `deployment-01M8FT5CC77BFK092BFMH4AYJH` (v80).

## 2026-11-27 AI Coach: fewer tips, only what was said (#147): backend v80
- After the live test: at most 2 tips per tick (usually 1 or none), only facts in the transcript, one tip per topic, a half-spoken sentence waits one tick, all earlier tips shown to the model.
- Checks: backend 1705 tests. Replay of a fragmented transcript with real model calls: 4 tips per call instead of 13; invented facts in 0 of 8 runs (1 of 8 at the default temperature, now 0.2). NOT verified in a live meeting. No code checks a tip against the transcript.
- Deployed from a clean detached checkout of `origin/main` with no bot, coach session, recording or call open; no migration or secret change; detailed health healthy. Rollback: image `deployment-01M8FNANH58YCSRQ4VNAX3K0NP` (v79).

## 2026-11-27 Release fixes: AI Coach, sign-in, test traffic, release-check defects (#140 to #143, migrations 039 and 040): backend v77 to v79, web v44 to v47
- #142 AI Coach follows the meeting bot; #140 sign-in retries and calendar connect results; #141 our own and robot traffic left out of counts, web holds short or silent recordings; #143 speaker names on Android, keyboard insets, speaker numbers from 1, pending uploads shown to their owner, confirmation before deleting audio, join errors, Slack and Notion action items.
- Database: 039 and 040 dry run in a rolled-back transaction, then applied (about 15:12 PT). The account rules are private and not in this repository. Event rows were saved first. After: 488 accounts count as real; anonymous and signed-in roles cannot run the new functions or read the rules table. Rollback: `backend/supabase/rollbacks/040_test_traffic_history_down.sql`, then 039.
- Backend: from a clean detached checkout of `origin/main`, with no recording, bot run, coach session or phone call open. v77 at `1095aee` (`deployment-01M8FJYS2A03FYD91X4C1R9H49`), v78 at `10d5225` (`deployment-01M8FMJY710BZ8JNNP0P5S9Z3G`), v79 at `ef0c285`. Detailed health healthy, no stale loop. No secret change. Rollback to before today's fixes: image `deployment-01M8FC4JQA89YT218EGX6KV64P` (v76).
- Web: deployed by the workflow on each merge; each run's health watch passed.
- Checks: backend 1693 tests; web 225; Android 406 unit tests, lint 0 errors (branch runs before merge).
- NOT verified: a live meeting with AI Coach, a real Google sign-in or calendar connect, a real Slack or Notion delivery.

## 2026-11-27 Android 1.7.18 (71) released to production; privacy text and Data safety updated
- Owner approved on 27 November. Play edit committed 16:27 PT: production, beta, alpha and internal all `completed` on 71 at 100% (before: 68 on production, beta and alpha). Built from `origin/main` `69ca700` (#144), tag `play/1.7.18-71`, AAB sha256 `1e7b9d59c6582a3a...`, upload-key signature, no new permission. Committed is not yet served: Play review was pending at the time of writing.
- Before the release: #145 updated meetingmind.org privacy and terms (web deployed by the workflow); the company privacy page was updated (kreative-koala-legal #20); the Data safety form was resubmitted with one change from the 24 November answers ("App functionality" for approximate location), accepted by the API.
- Checks: 406 Android unit tests, lint 0 errors; emulator smoke test of this bundle passed (upgrade from 68 with a pending upload, two-voice recording, summary, delete confirmations, second account, tabs). On the test phone: upgrade kept sign-in and recordings, speaker names, keyboard on Chat and Record. AI Coach live meeting passed: bot admitted, 14 tips, first after 77 s.
- NOT verified: the Play-signed APK, a real Google sign-in, a calendar connect, a denied bot.

Included since 1.7.15 (68):

- AI Coach follows the meeting bot: a session is no longer ended by leaving the live transcript view, a start is not lost when the join screen closes, the tips stream reconnects and a restarted app picks the session up; the app says when the bot is waiting to be let in, why it failed and what to do, and why the coach stopped (strings in all languages). Needs the backend from the same change (older backends: no new messages, nothing breaks). No new permission. Checks: `:app:testDebugUnitTest` and `lintDebug` 0 errors. No device run, no live meeting.
- Phone calls by country: the app sends the SIM and network country (device region only without either) on phone requests, no new permission; the server decides whether the Phone tab is shown (design: "Who is shown the feature"). Builds without this are told "not available" unless the account is a tester. Checks: `:app:testDebugUnitTest` 337 tests, 0 failures; `lintDebug` 0 errors. No device run.
- Own number and phone agent (#127): a "My number" tab on the Phone screen, shown only when the server says so; call results with summary, collected details and transcript; purchase hidden unless the server offers it; strings in all languages. No new permission. Checks: `:app:testDebugUnitTest` 330 tests, 0 failures; `lintDebug` 0 errors. Before release: the privacy page and Play data safety need the phone call wording.
- Phone calls: the Phone tab appears only when the server says the account has phone calls; verify own number, consent screen before every call, microphone foreground service during a call, business question, strings in all languages. No new permission. Checks: `:app:testDebugUnitTest` 318 tests, 0 failures; `:app:assembleDebug`; `lintDebug` 0 errors. No device run. Before release: the privacy page and Play data safety need the phone call wording.

- Stop no longer uploads a recording under 10 seconds, or one whose level never reached 1% of full scale. The recorder pauses and the user picks "Keep going" (same recording) or "Record again" (replaces it); closing the box leaves it paused. A silent recording of 10 seconds or more also offers "Upload anyway", so a wrong level reading cannot trap a real meeting. A recording stopped from the notification is not checked: it is not uploaded by itself and waits in the "not uploaded" banner as before.
- Allowing the microphone on first run no longer starts a recording.
- Android now posts anonymous record steps to `POST /api/activation/events` (platform `android`, no server change): `record_clicked` with `step` = tap, mic_granted, mic_denied, start_failed, stop_ok, held_short, held_silent, keep_going, record_again, upload_anyway or check_dismissed; `first_recording_started` (every start, `again` after Record again); `first_recording_done` (every upload: `ok`, `seconds`, `auto`). `test` is true on debug builds and Firebase Test Lab. The web funnel check filters `platform = 'web'`, so it is unaffected.
- Before release: the privacy page names these steps for the website only; add the app.
- Checks: `:app:testDebugUnitTest` 314 tests, 0 failures; `:app:assembleDebug`. No device run.

## 2026-11-27 Calling shown only in supported countries, still switched off (migration 035): backend v73
- Change (#129): who is shown calling is decided on the server by account switch, tester list, SIM or network country (`PHONE_COUNTRIES`, unset, so `US,CA`; device region only without either) and verified numbers; a request without a country is "not available"; no answer asks an app to update; usage counts include only accounts that were shown the feature, by country. **All switches unset.**
- Database: migration `035_phone_audience_counts` applied before the deploy (dry run in a rolled-back transaction first; there were no phone usage events). It only redefines the two count functions and adds `phone_audience()`. Reverse: `backend/supabase/rollbacks/035_phone_audience_counts_down.sql` (run it before ever re-applying 032 or 034).
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `7f3672a`. No secret set or unset. Quiet moment checked: no unfinished recording, bot run, live segment, due auto-join, coaching session or phone call.
- Verified: `tsc` clean, vitest 109 files / 1569 tests; `/health/detailed` healthy, nine loops fresh; all 142 compiled `.js` files on the machine identical to a fresh build of the same tree; secret names and states unchanged and no phone switch in the machine's environment; with a throwaway example.com account (since deleted), with and without US country headers, `/api/phone/status` answered `enabled: false`, the two lists were empty and every other route tried answered 404 `FEATURE_DISABLED`, with no event or phone row written; unauthenticated 401; unsigned carrier and agent webhooks 403; owner funnel and steps routes refuse without the secret (401) and answer with it (no rows).
- NOT verified in production: any answer to somebody who is shown the feature (calling is off), so the country rule itself is covered by tests only; no device run, so the app reading a real SIM or network country is untested.
- Rollback: `flyctl deploy -a summary-ai-backend --image registry.fly.io/summary-ai-backend:deployment-01M8DHZ8Z3FYNECDJASJCMQ80S` (v72); the new count functions also work with v72.

## 2026-11-27 Free agent trial, switched off, and collected call details (migration 034): backend v72
- Change (#127): a free trial of an own number with an agent (design: `docs/superpowers/specs/2026-11-26-mm-phone-calls-design.md`), the agent result's collected details kept and returned, step counts and alerts. **All switches unset**, `PHONE_AGENT_TRIAL` included.
- Database: migration `034_phone_agent_trial` applied before the deploy (dry run in a rolled-back transaction first). Reverse: `backend/supabase/rollbacks/034_phone_agent_trial_down.sql`.
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `7f30172`. No secret set or unset. Quiet moment checked: no unfinished recording, bot run, live segment, due auto-join, coaching session or phone call.
- Verified: `tsc` clean, vitest 107 files / 1545 tests, build; `/health/detailed` healthy, nine loops fresh; all 141 compiled `.js` files on the machine identical to a fresh build of the same tree; trial and purchase off, numbers and agents not wired; no trial row; carrier and agent webhooks refuse unsigned requests (403); owner routes refuse without the secret (401) and answer with it; the calls subaccount holds no number, recording or caller ID.
- Rollback: `flyctl deploy -a summary-ai-backend --image registry.fly.io/summary-ai-backend:deployment-01M8DDS08NZYEDSB8TS3WHRR1P` (v71).

## 2026-11-27 Phone numbers, subscription check, incoming calls and agents, switched off (migration 033): backend v71
- Change: phases 2 and 3 of `docs/superpowers/specs/2026-11-26-mm-phone-calls-design.md`, server only. **All switches unset**: `PHONE_NUMBERS_SCHEMA`, `PHONE_PURCHASE_ENABLED`, `PHONE_PLAN_*`, `CALLDESK_PARTNER_*`, as well as `FEATURE_PHONE_CALLS` and `PHONE_CALLS_TESTER_IDS`. No number was bought, no agent exists, nothing can be purchased. No app screens for these yet.
- Database: migration `033_phone_numbers_agents` applied before the deploy (dry run in a rolled-back transaction first). Reverse: `backend/supabase/rollbacks/033_phone_numbers_agents_down.sql`.
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of the PR head, merged right after. No secret set or unset. Quiet moment checked.
- Verified: `tsc` clean, vitest 106 files / 1512 tests, build; `/health/detailed` healthy, nine loops fresh; carrier and Calldesk webhooks refuse unsigned and forged requests (403); owner routes refuse without the secret (401); funnel query answers; read-only number search returns US and Canada numbers; the calls subaccount holds no number, recording or caller ID.
- NOT verified: any incoming call, any agent session or result, any Google Play purchase, any number purchase.
- Rollback: `flyctl deploy -a summary-ai-backend --image registry.fly.io/summary-ai-backend:deployment-01M8DD2GF5V22JV71TY6SC4XZF` (v70).

## 2026-11-27 Summaries follow the recording's language (#124): backend v70
- Cause: with no summary language chosen ("Same language as the recording" on the web; Android sends none) the English summary prompt named no language, so the model answered in English.
- Change: the detected spoken language is named in the prompt; a PDF (no detected language) is asked to follow its text; a chosen language still wins; regenerate summary no longer drops the chosen language. Stored summaries are not rewritten. No migration, no secret change, no web or Android change.
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `2dbafb2`, on top of v69. Quiet moment checked: no unfinished recording, bot run, live segment, due auto-join, coaching session or phone call.
- Verified: `tsc` clean, vitest 104 files / 1481 tests. In production with a throwaway example.com account and synthetic speech (since deleted): no choice gave Spanish, French, Hindi and English summaries in those languages; Spanish audio with English chosen gave English, also after regenerate; a French PDF gave French; regenerate of the French recording stayed French. `/health/detailed` healthy with all nine loops fresh; all 134 compiled `.js` files on the machine identical to a fresh build of the same tree. Calling still off: `/api/phone/status` answers `enabled: false`, `verify/start` 404, both switches unset, unsigned voip webhook 403.
- NOT verified: real speech from a person, mixed-language audio in production, a very long recording in production (checked against the model with a made-up transcript only), transcription languages other than those above, live insights, Q&A, coaching and follow-up email language (unchanged).
- Rollback: `flyctl deploy -a summary-ai-backend --image registry.fly.io/summary-ai-backend:deployment-01M8DCK0B7DR3NPH83WKK4ECJV` (v69), then revert #124 on main.

## 2026-11-27 Phone calls rebuilt, switched off (migration 032): backend v69
- Change: `docs/superpowers/specs/2026-11-26-mm-phone-calls-design.md`, phase 1 (own number verified with the carrier, United States and Canada, server spend control, recording notice and consent, recordings into the app, funnel events). **Calling is off for everyone**: `FEATURE_PHONE_CALLS` and `PHONE_CALLS_TESTER_IDS` are unset. The notice wording is not approved.
- Database: migration `032_phone_calls_repair` applied to Supabase `mlofjzlmncgnhxbiuemf` before the deploy (additive; dry run in a rolled-back transaction first). Reverse: `backend/supabase/rollbacks/032_phone_calls_repair_down.sql`.
- Secrets added (new names only, none overwritten): `PHONE_TWILIO_ACCOUNT_SID`, `PHONE_TWILIO_AUTH_TOKEN`, `PHONE_TWILIO_API_KEY_SID`, `PHONE_TWILIO_API_KEY_SECRET`, `PHONE_TWILIO_TWIML_APP_SID` (Twilio subaccount "MeetingMind Calls", created for this) and `PHONE_NUMBER_HASH_KEY` (random). Subaccount: dialing limited to United States/Canada, monthly usage alarm to `/v1/webhooks/twilio/usage-alarm`.
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of the PR head (based on main `2727d9a`), merged to main right after. Quiet moment checked: no unfinished recording, bot run, live segment, due auto-join, coaching session or phone call.
- Verified: backend `tsc` clean, vitest 1471 tests (SQL spend rules run on a local Postgres); `/health/detailed` healthy with all nine loops fresh; every carrier webhook refuses unsigned and forged requests (403); a correctly signed request is accepted; one real verification call from the subaccount to our own machine-answered number (40 s) completed, nobody entered the code, no caller ID was registered and the carrier's signed callback was accepted.
- NOT verified: a real verification by a person, a real call from the app, the recording notice on a live call, recording and transcript from a live call, the settlement of a live call.
- Rollback: `flyctl deploy -a summary-ai-backend --image registry.fly.io/summary-ai-backend:deployment-01M8CNWRWY6SKY6DXHXFQHHCKR` (v68); prefer fixing forward. To only switch calling off, unset the two switches.
- Android changes are merged and NOT released (see below). Web unchanged (phone pages stay hidden).

## 2026-11-26 Web sign-up fixes, step counts, first-recording report (#119): backend v68, web v43
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `464634a`. Web: `web-deploy.yml` on the merge (run 45885190510 succeeded, no rollback). No migration, no secret set or unset. Calendar settings untouched.
- Quiet moment checked: no open bot run, no unfinished recording touched in 20 minutes, no live segment in 15 minutes, no auto-join due within 45 minutes, no open coaching session.
- Web: `NEXT_PUBLIC_ACTIVATION_EVENTS=1` is now set in `web/fly.toml` (anonymous step counts into `activation_events`; not sent with Do Not Track or Global Privacy Control; off again by removing that line). Privacy page says so. `/auth?error=` shows a message; no hydration errors on a direct visit to `/recordings/new`; no `Infinity:NaN` in the player; `first_recording_started` only after the microphone opened.
- Backend: loop `FirstRecordingAlert` (every 5 minutes) reports flow `first_recording_failed` when a user's first recording fails or has no speech; clear test accounts are skipped. `/health/detailed` now lists eight loops.
- Verified live with throwaway example.com accounts (since deleted, with their 7 test step rows): email sign-up to summary on web (browser recording 47 s, and a file upload), Google button reaches Google's sign-in page, a silent recording showed "No speech detected", all seven step events were stored, and the loop logged "skipped a test account". Backend `tsc` clean, vitest 101 files / 1379 tests; web 198 tests.
- NOT verified: a report actually sent for a real user (needs a real first-time failure), Google sign-in past Google's page, password reset email.
- Rollback: backend `flyctl releases rollback 67 -a summary-ai-backend`; web `flyctl deploy -a meeting-mind-web --image registry.fly.io/meeting-mind-web:deployment-01M89WXC4EMVGBM9MQWT88T2NT` then revert #119 on main.

## 2026-11-26 Backend v67: Google Calendar redirect address corrected (config only)
- `GOOGLE_REDIRECT_URI` secret updated to `https://summary-ai-backend.fly.dev/api/calendar/callback/google` (owner request). It still pointed at the old Cloud Run host, which answers 404, so Google Calendar connections could not complete. The new address was added to the OAuth client first and Google accepted it. No code, image or migration change.
- Checked: /health 200, no startup config warning. Not verified: a real end-to-end calendar connection by a user.
- Rollback: set `GOOGLE_REDIRECT_URI` back to `https://summary-ai-backend-917362189743.us-central1.run.app/v1/api/calendar/callback/google` (a dead address, so only if the new one is rejected).

## 2026-11-26 Backend v66: live transcription fallback alert only for Soniox-primary runs (#115)
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `6d6ab89`; previous v65. Web not deployed. No secret set or unset, no migration.
- Change: `LIVE_STT_FALLBACK_MIGRATION_MISSING` is raised only for a Soniox-primary bot run. Shadow and Recall runs log a warning. Migration 030 is still NOT applied; apply it (runbook step 0 in `backend/LIVE_STT.md`) before any Soniox-primary traffic.
- Quiet moment checked: no open bot run or active meeting, no unfinished recording touched recently, no live segment in 15 minutes, no auto-join due within 45 minutes, no open coaching session.
- Verified: `tsc` clean, vitest 100 files / 1373 tests; `/health/detailed` healthy with all seven loops fresh; all 119 compiled `.js` files on the machine identical to a fresh build of the same tree. NOT verified: a live meeting after the deploy.
- Expected alert: `BAD_GOOGLE_REDIRECT_URI` at boot, until the configuration change in #110 is made.
- Rollback: `flyctl releases rollback 65 -a summary-ai-backend`.
- Android #116 (automatic retry of a failed recording upload) is merged and NOT released; it needs a release after 1.7.15 (68). `testDebugUnitTest` 304 tests, 0 failures; `lintDebug` 0 errors; no device run.

## 2026-11-27 Short calls free, asking about more minutes, phone summaries (migration 038, backend v76, Android 1.7.17 internal)
- Owner approved on 27 November. #137: outgoing calls under 15 seconds use no free minutes (first 5 a month); the app asks about interest in more minutes at 5 or fewer, with nothing to buy; summaries of phone calls leave out the recording notice and consent. 038 also puts forwarded incoming calls back into the minutes shown, which 037 had left out.
- Database: dry run in a rolled-back transaction, applied at 12:46 PT with no call open; read back limits 15 s and 5 calls, 30 minutes, same cap; server access only.
- Backend: v76 from a clean detached worktree of `origin/main` `ee15839`, image `registry.fly.io/summary-ai-backend:deployment-01M8FC4JQA89YT218EGX6KV64P`; no recording, bot run or phone call open; no secret change; health 200. Rollback: image `deployment-01M8DMBSHZRNPKZ2JD071FSDAG` (v73 to v75 build).
- Android: 1.7.17 (70) on Play internal testing only (12:51 PT), built from `6f28f1d` (#138), tag `play/1.7.17-70`, AAB sha256 `ed7f4492793dd4c8...`, upload-key signature, no new permission. Production, beta and alpha stay on 1.7.15 (68). Installed on the test phone over the side-loaded copy.
- Checks: backend 1603 tests; Android 351 unit tests, lint 0 errors. Summary wording checked with a real model on made-up transcripts only.
- NOT verified: the new card on a device, a real call after the change, native review of the new translations.

## 2026-11-27 Database: minutes shown during a call (migration 037, calling switched off for the public)
- Found in the first real test: while a call was in progress the app showed no free minutes left and said they were used up, because the whole reservation counted. `phone_budget()` now shows finished calls plus the started minutes a connected call has run. What a new call may use is unchanged.
- Dry run in a rolled-back transaction, then applied at 11:56 PT with no call open; read back: server access only. No server or app release. Backend tests: 1570 passed. Not yet watched during a live call after the change.
- Running migration 032 again puts the old figure back. Reverse: `backend/supabase/rollbacks/037_phone_minutes_shown_down.sql`.

## 2026-11-27 Android 1.7.16 (69), Play internal testing track only
- Owner approved on 27 November, to test the phone calling screens with a Play-signed build. Read back after commit (11:42 PT): internal 1.7.16 (69) `completed`; production, beta and alpha unchanged at 1.7.15 (68).
- Built from `main` `b4d1245` (#134, version bump only) in a clean detached worktree; tag `play/1.7.16-69`. AAB sha256 `e32b4f82c5f0b708...`, upload-key signature (`jarsigner -verify` ok), targetSdk 36, no permission added compared with an installed Play build.
- Checks: `testDebugUnitTest` 337 tests, 0 failures; `lintDebug` 0 errors; `bundleRelease`.
- NOT verified: any device run, a real call. Not for beta or production before the privacy page and the Play data safety form cover phone calls.

## 2026-11-27 Database: free phone-agent trial places lowered to 3 (migration 036, switched off)
- Owner decision. `phone_trial_limits()` now allows 3 trials open at once and 3 started in a calendar month (was 5 and 5); the other limits are unchanged. No server deploy, no setting change, no trial existed.
- Dry run in a rolled-back transaction, then applied at 11:05 PT; read back 3 and 3, server access only. Backend tests: 1569 passed.
- Running migration 034 again would put 5 back. Reverse: `backend/supabase/rollbacks/036_phone_trial_three_down.sql`.

## 2026-11-27 Android 1.7.15 (68) raised to 100% on Play production
- Owner approved on 27 November. Read back after commit (10:53 PT): production 1.7.15 (68) `completed`; 1.7.13 (66) is no longer on the track. A completed release cannot be halted: rolling back means a new version code.
- Before raising: no error report, error issue or text review for versionCode 68 since 11-25, and Play returned no crash or ANR rate rows. That is an absence of data at this install base, not a measured clean rate.
- The listing text published the same day (#131) was read back unchanged after this commit.

## 2026-11-25 Android 1.7.15 (68), Play production, staged 20% (replaces the 20% rollout of 67)
- Tag `play/1.7.15-68` = `main` at `44d946c` (#113, version bump only on top of `253aac4`). Built from exactly this commit in a clean detached worktree; the `paywallkit`, `ratingkit` and `crosspromokit` library modules come from their local checkouts, as before.
- Play read back after commit: production 1.7.15 (68) `inProgress` userFraction 0.2, 1.7.13 (66) `completed`; 1.7.14 (67) is no longer on the track. Beta, alpha and internal moved to 68 `completed` (they held 54, 54 and 60). Uploaded with the Play edit API.
- 67 before replacing it (read 2026-11-25, data up to 11-24): Play returned no crash or ANR rate rows and no crash or ANR issue for versionCode 67 or 66 in 28 days. That is an absence of data at this install base, not a measured clean rate. No review in the reviews API window.
- targetSdk 36 / minSdk 26, Play Billing 8.0.0, upload-key signature (`jarsigner -verify` ok), AAB sha256 `21965a7badaaa15e4a3a0a512425a2376d7c27e4a2421786da32cb518f378613`. No permission added compared with the Play-generated APK of 67.
- Release note (en-US): "The Phone tab has been removed. A recording in progress can no longer be uploaded or discarded by mistake, and a failed calendar connection now returns you to the app."
- Contents: the Android changes of #110, on top of 1.7.14 (67).
- Checks: `testDebugUnitTest` 293 tests, 0 failures; `lintDebug` 0 errors (471 warnings).
- NOT verified: any device run, the Play-signed build, a real calendar sign-in. Google calendar connect stays broken until the redirect configuration in #110 is changed.
- Rollback: halt the staged rollout; 1.7.13 (66) stays completed. Promotion to 100% needs 24-48 h of crash/ANR review first. Not promoted.

## 2026-11-25 Database: client write lockdown (Supabase `mlofjzlmncgnhxbiuemf`), migration 031
- Applied to production before this was committed, recorded as `031_client_write_lockdown`. No deploy, no data change, no secret change.
- New in production: signed-in users can no longer write `recordings`, `meetings` or `bot_runs` directly (owner reads unchanged). The apps and website write through the backend only.
- Parts 1 and 2 of the file record what production already had since 2026-11-03 (live transcript tables server-written; only harmless profile columns client-writable), so a database rebuilt from the repo matches.
- Verified with role checks in transactions that were rolled back (client writes refused; owner reads, own-profile update and service-role writes pass), `/health/detailed` healthy, site 200. NOT verified: a signed-in device session after the change.
- Reverse: `backend/supabase/rollbacks/031_client_write_lockdown_down.sql`.

## 2026-11-25 Silent feature failures and coaching credit fixes (#110): backend v65
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `7f7be54`; previous v64. Web not deployed (`web/` unchanged). Android not released.
- Change: the coaching debug credit grant route is removed; credit debit and refund are one per session and a session starts only on the caller's own recording; live insights read fenced model replies; calendar callback failures are reported, the first import after connecting works and runs once per connection; meetings whose bot run ended are closed; `AbandonedUploads` and `AccountPurgeRetry` are in the loop watchdog; invariant changes. No migration, no secret set or unset.
- Quiet moment checked: no open bot run, no recording pending, uploading or processing, none touched in 10 minutes, no bot job due within 30 minutes, no open coaching session.
- First reconciler pass closed exactly the 11 meetings left `bot_joining` since June, as listed by a read-only query before the deploy: 7 to `failed` (`STATUS_NEVER_REPORTED`), 4 to `completed`. No row deleted (51 meetings before and after); no recording, bot run or coaching credit row changed.
- Verified: `tsc` clean and vitest 100 files / 1371 tests pass on the merged tree; Android `testDebugUnitTest` 293 tests, 0 failures; `/health` and `/health/detailed` healthy with all seven loops fresh; all 119 compiled `.js` files on the machine identical to a fresh build of the same tree; the coaching router loaded from the running image has no `grant-debug` route. An unauthenticated POST to it answers 401 (router authentication runs before routing, as before), so a 404 with a signed-in user was NOT observed.
- Watched for 7 minutes after the deploy, including the first invariant pass at +5 minutes: no error line in the logs, and the failure reporter received only the expected alert.
- Expected alert: `BAD_GOOGLE_REDIRECT_URI` (sent once at boot). Google calendar connect stays broken until the OAuth client and `GOOGLE_REDIRECT_URI` are changed (see #110).
- NOT verified: a signed-in request, a real calendar sign-in, a live meeting or live insights in production, a coaching session, any device run.
- Android: the app changes in #110 (no upload or discard of the file being recorded, calendar error link returns to the app, calendar screen reloads on return, debug credit call removed) need a release after 1.7.14 (67).
- Rollback: `flyctl releases rollback 64 -a summary-ai-backend` brings the debug grant route back, so prefer fixing forward. Rolling back does not undo the 11 meeting rows.

## 2026-11-25 Phone calls switched off (#108): web v42, backend v64, Android 1.7.14 (67) staged 20%
- Change: the phone call feature is hidden behind flags that are off (`FEATURE_PHONE_CALLS` on the backend, `PHONE_CALLS_ENABLED` in `web/src/lib/features.ts`, `FeatureFlags.PHONE_CALLS` on Android). The code stays. The PR text describes what each surface answers.
- Web: `web-deploy.yml` on the merge (run 45667754614 succeeded, no rollback). Verified live: `/phone` and `/phone/settings` answer 307 to `/recordings`; `llms.txt` is identical to main; the landing page has no phone call claim.
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `3fca3c4`. Delta since the v63 build (`55b3d15`) in `backend/`: only #108. No secret set or unset; `FEATURE_PHONE_CALLS` is unset. Quiet moment checked: no scheduled bot job, no open bot run, no unfinished recording, no active coaching session.
- Backend verified: `/health/detailed` healthy with all loops fresh; an empty `POST /v1/webhooks/twilio/voip-outbound` answers the "no longer available" TwiML; unauthenticated `GET /v1/api/phone/calls` still 401; all 117 compiled `.js` files on the machine are identical to a fresh build of the same tree. The Recall webhook routes, their signature check and raw-body capture are unchanged in the diff; no Recall delivery was seen in the logs after the deploy, so that was not observed live. NOT verified: signed-in phone routes in production, a live Twilio call, a bot joining a meeting.
- Android: Play production 1.7.14 (67) `inProgress` at userFraction 0.2; 1.7.13 (66) `completed`. Read back from the production track after commit (edit `17507256417470950378`, made with the Play edit API; the fastlane lanes have no rollout setting). Tag `play/1.7.14-67` on `3fca3c4`. AAB sha256 `cb9789cdf680999dc547579f736b1e524a11589fef09be0d3f39864334004065`. Release note (en-US): "The Phone tab has been removed. A language chosen for the app before its first launch is now kept."
- Android contents since `play/1.7.13-66`: #108 (no Phone tab; `FOREGROUND_SERVICE_PHONE_CALL` and its declaration, `MANAGE_OWN_CALLS`, `READ_PHONE_STATE` and the optional telephony feature removed) and #100 (a per-app language set before the first launch is kept).
- Android verified: `testDebugUnitTest` 289 tests, 0 failures; `bundleRelease` signed (jarsigner verified); merged manifest 67 / 1.7.14 without the removed entries. Store listing text, images and subscriptions were not changed. NOT verified: any device run, a Play-signed install, completion of Google's review, crash or ANR data.
- Rollback: backend `flyctl releases rollback 63 -a summary-ai-backend`; web `flyctl deploy -a meeting-mind-web --image registry.fly.io/meeting-mind-web:deployment-01M89RKD12F4WA30JM7JNHP89V` then revert #108 on main; Android: halt the staged 67 release while it is below 100%. Promotion to 100% needs 24-48h of crash/ANR review first. Not promoted.

## 2026-11-25 Meeting bot failures (#106): backend v63, web v41
- Backend: `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `55b3d15`. Web: `web-deploy.yml` on the merge (run succeeded, no rollback).
- Change: the bot failure reason is saved and shown, Zoom links without a passcode are warned about, "Join now", started and failed meetings stay listed, bots that never recorded end as failed.
- Quiet moment checked: no bot job due within 30 minutes, no bot run in the last 6 hours, only a finished upload 17 minutes earlier.
- First reconciler pass marked exactly six old never-admitted bot runs (and their meetings and recordings) failed. No email or push lines in the log after the deploy.
- Verified: tests rerun before merge (backend 1305, web 189, typecheck clean); `/health/detailed` healthy with all loops fresh; site `/` and `/auth` 200. NOT verified: a real bot joining a meeting.
- Rollback: `flyctl releases rollback 62 -a summary-ai-backend`; web `flyctl deploy -a meeting-mind-web --image registry.fly.io/meeting-mind-web:deployment-01M88987MVYRCNZNWS4HQYYAZB`. Rolling back does not undo the six rows.

## 2026-11-25 Backend v62: configuration only
- Same image as v61. Set `OUTREACH_EVENT_SECRET`, `OUTREACH_EVENTS_URL` and `ACTIVATION_EVENTS_ENABLED=true`, so outreach attribution reporting from #101 is now on. Off switch: unset `OUTREACH_EVENTS_URL`.

## 2026-11-24 Web (meeting-mind-web): outreach UTM captured and posted with utm_content (#104), release v40
- v39 (image `registry.fly.io/meeting-mind-web:deployment-01M80MVFF67NNXW4G3ZYX9MPSN`) -> v40. Deployed by `.github/workflows/web-deploy.yml` on the merge of #104 (tests, rollback target recorded, 90 s settle plus 5 health checks; run succeeded, no rollback). The web app has no long-running jobs; the loops are in the backend.
- Finding: the web client never called `POST /api/activation/attribution` in production, because `trackSignupDone` needs `NEXT_PUBLIC_ACTIVATION_EVENTS=1` at build time and that is not set in `web/fly.toml`. So #104 adds an independent path: `src/lib/outreach.ts` keeps `utm_source/utm_campaign/utm_content` from an outreach landing URL (localStorage `outreach_first_touch`, first touch wins, 30 days, try/catch), and `OutreachAttributionSender` in the dashboard layout posts `{ utm_source, utm_campaign, utm_content, platform: 'web' }` once for an account created in the last 7 days, then forgets it (a failed post keeps it; an older account's touch is dropped unsent). Skipped when the browser sends Do Not Track or Global Privacy Control. `parseUtm` also keeps `utm_content` (outreach only, case kept) so the existing call carries it when the activation flag is turned on. No cookie, no third-party script, no anon id or referrer on this path.
- Tests before merge: `npm test` 179 pass, 0 fail; `tsc` clean; `next build` clean with the fly.toml public build args. Also fixed the stale `navTabsLanguage` test (language map moved to `backend/src/lib/outputLanguage.ts`).
- Verified live (headless Chromium, no sign-in, no account): meetingmind.org and meeting-mind-web.fly.dev `/` and `/auth` 200; with `?utm_source=outreach&utm_campaign=selftest&utm_content=x` localStorage `outreach_first_touch` holds exactly those three fields plus a timestamp; without the params nothing is stored; no cookies, no console errors. NOT verified: the post after a real sign-up (would create an account); covered by unit tests of the body and the 7-day guard. Backend reports nothing until `OUTREACH_EVENTS_URL` and the secret are set (docs/OUTREACH-ATTRIBUTION.md), and nothing is stored here until `ACTIVATION_EVENTS_ENABLED=true`.
- Rollback: `flyctl deploy -a meeting-mind-web --image registry.fly.io/meeting-mind-web:deployment-01M80MVFF67NNXW4G3ZYX9MPSN` (see docs/web-deploy.md), then revert #104 on main.

## 2026-11-24 Backend (summary-ai-backend): outreach attribution reporting (#101), release v61, flag OFF
- Fly release v61 (previous v60, image `registry.fly.io/summary-ai-backend:deployment-01M85HVXGK26HWJGM331VTSH89`). `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `e588eb3`; worktree `backend/` tree equals `origin/main:backend` (`d8e7f30620e3884f806dc2043db378b1c2affd7e`). Delta from the v60 build (`ee5cb3e`): only #101.
- What it does: signup (from `POST /api/activation/attribution` for utm_source=outreach) and activated (first completed recording) events to the Calldesk outreach metrics layer. Does nothing unless `OUTREACH_EVENTS_URL` and an event secret are set; neither is set, no secret was touched. See `docs/OUTREACH-ATTRIBUTION.md` for the enable steps and `docs/outreach-baseline.sql` for the 14-day baseline query.
- Quiet moment checked first: no user traffic in the logs, only health checks and the background loops. Verified after deploy: `/health/detailed` healthy with all loops fresh, `POST /api/activation/attribution` without a token still 204 (ACTIVATION_EVENTS_ENABLED is not set in production, so attribution is not stored yet). vitest 91 files / 1281 tests pass, tsc clean.
- Rollback: `flyctl releases rollback 60 -a summary-ai-backend`.

## 2026-11-23 Android 1.7.13 (versionCode 66): Traditional Chinese and output language, staged 20%
- Play production at release time: 1.7.13 (66) `inProgress` at userFraction 0.2; 1.7.12 (65) `completed`. Read back from the production track after commit. Later raised to 100%: read as `completed` on 2026-11-25 (see the 1.7.14 entry above). Release note (en-US): "Traditional Chinese for Taiwan and Hong Kong, and meeting titles and errors in your language."
- Tag `play/1.7.13-66` on main SHA `0c07db00ffe3ca6884d513a908b4cac8cb1ac346` (PR #98, squash; built tree identical to main). AAB sha256 `f5bd0ca39aed35de3667b5a33a2af63640c59295e398b803f71eefe3ea4ae32b`.
- Contents: Android side of #93 (explicit output language sent to the backend) and #95/#96 (zh-TW, zh-HK, `values-b+zh+Hant`). Backend for both is already live (v59, v60).
- Verified: `testDebugUnitTest` 282 tests, 0 failures; `bundleRelease` signed with the upload key (jarsigner verified); merged manifest versionCode 66 / versionName 1.7.13. Device (Pixel 9 Pro, side-by-side `.dbg` debug build of the same tree, uninstalled afterwards; owner install untouched): sign-in screen under per-app locales zh-TW (Traditional, TW wording), zh-HK (Traditional, HK wording), zh-CN (Simplified), es and en all correct, no FATAL/ANR. Not tested on device: signed release AAB itself (cannot install over the Play-signed app), screens past sign-in.
- Was at 20% when this entry was written; since raised to 100% (see the first bullet).

## 2026-11-23 Backend (summary-ai-backend): Traditional Chinese output language (#95), release v60
- Fly release v60 (previous v59, image `registry.fly.io/summary-ai-backend:deployment-01M855TND6ZZHSE10Y172EQNW2`, built from `63d6069`). Deployed with `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `ee5cb3e`; worktree `backend/` tree equals `origin/main:backend` (`6ed54eb8a3e3a7d5677d3d487fabf6db38897d95`).
- Delta proof (backend deploys were frozen for the Soniox rollout, so this was checked first): `git log 63d6069..origin/main -- backend/` is only `3031d38` (#95); `git diff 63d6069..origin/main --stat -- backend/` is `src/lib/outputLanguage.ts` and `test/output-language.test.ts`, nothing else. No Soniox, STT provider, feature-flag, migration, package.json, Dockerfile or env change shipped. #96 (zh-TW wording) is Android resources only. v59 confirmed as the newest release before this deploy.
- What it does: `output_language` zh-TW / zh-Hant => "Traditional Chinese (Taiwan)", zh-HK / zh-MO => "Traditional Chinese (Hong Kong)", bare zh / zh-CN / zh-Hans => "Simplified Chinese" (was "Chinese"). Own-key whitelist kept, so `constructor` / `__proto__` give no instruction.
- Verified: `tsc` clean, vitest 90 files / 1264 tests pass (`--maxWorkers=2`, on this worktree); no live meetings or user traffic in the logs before deploy (only health checks and background loops); after deploy `/health` 200, `/health/detailed` healthy with all five loops fresh; unauthenticated question call still 401 "Missing or invalid authorization header", same as before; deployed `/app/dist/lib/outputLanguage.js` contains the Taiwan and Hong Kong names (1 match each). NOT verified end to end: no authenticated call with `output_language` (no test user token); covered by unit tests only.
- Secrets: names only listed, none set or unset.
- Rollback: `flyctl releases rollback 59 -a summary-ai-backend` (or `flyctl deploy --image registry.fly.io/summary-ai-backend:deployment-01M855TND6ZZHSE10Y172EQNW2 -a summary-ai-backend`).

## 2026-11-23 Backend (summary-ai-backend): output language (#93), release v59
- Fly release v59 (previous v58, 2026-11-13 17:07 PT, image `registry.fly.io/summary-ai-backend:deployment-01M7AXYCHQHG60W6PQWEDK8565`). Deployed with `flyctl deploy --remote-only` from a clean detached worktree of `origin/main` at `63d6069`.
- Delta proof: the compiled `dist/` of v58 (read over `flyctl ssh`) is file-for-file identical to a fresh `tsc` build of `a0826f2`, the last `backend/` commit before #93. `git log a0826f2..origin/main -- backend/` is only `63d6069` (#93): no Soniox, STT provider, feature-flag, migration, package.json, Dockerfile or env change shipped. The v59 `dist/` is identical to a build of main (`.map` files and the `llmUsage.js` copy step aside).
- What it does: Q&A, live insights and coaching append a language instruction when an explicit `output_language` is given (own-key lookup, so `constructor` or `__proto__` give no instruction); no language means unchanged prompts; `Errors.*` carry a stable `code`, `message` unchanged. Android (#93) sends `output_language` only for an explicit preference; `auto` or empty sends nothing.
- Verified: `tsc` clean, vitest 90 files / 1262 tests pass; `/health` 200 and `/health/detailed` healthy with all loops fresh; an unauthenticated question call still answers 401 "Missing or invalid authorization header", same as before. NOT verified end to end: no authenticated call with `output_language` `th` or `constructor` (no test user token); covered by unit tests only.
- Secrets: names only listed, none set or unset.
- Rollback: `flyctl releases rollback 58 -a summary-ai-backend` (or `flyctl deploy --image registry.fly.io/summary-ai-backend:deployment-01M7AXYCHQHG60W6PQWEDK8565 -a summary-ai-backend`). Old Android clients are unaffected either way.
- Android for #93 NOT released: Play production still has 1.7.12 (65) `inProgress` at 20%, so no new upload was staged (an upload would replace the in-progress release). Next release needs 65 promoted to 100% (or halted) first; the old backend accepted the new fields, and the app falls back safely.

## 2026-11-21 Web (meetingmind.org): Gaugemint website visits on /admin (#91), release v39
- GitHub Actions `Web deploy (Fly)` run 44980866740 for `8c20741` (squash merge of #91), success. Adds a server-rendered "Website visits (Gaugemint)" section to /admin (framed Gaugemint embed), shown only to admins and only when the Fly secret `GAUGEMINT_EMBED_URL` is set (set before the merge as a new secret: v38 was that secret change, copy in Keychain `GAUGEMINT_EMBED_URL_meetingmind.org`; Gaugemint site meetingmind.org has embed origins https://meetingmind.org and https://www.meetingmind.org). The URL is validated (`web/src/lib/gaugemintEmbed.ts`) and never reaches client JS (checked in the build output).
- Verified after deploy: anonymous `/admin` answers 307 and its HTML contains no embed address. NOT verified: the framed dashboard itself renders for the admin Google account (needs a login); check it once and note it here.
- Tests before merge: 170 pass, 0 fail, `tsc` and `next build` clean.

## 2026-11-21 Web (meetingmind.org, Fly `meeting-mind-web`): Gaugemint visit counter on the landing page (#89) + install-referrer tag (#83) finally live
- Release v37 via the GitHub Actions `Web deploy (Fly)` run for `86ee24f` (squash merge of #89), 5m14s, success. It shipped #83 (the Play-link install referrer `utm_source=meetingmind_web`) together with #89.
- CORRECTION of the 2026-11-17 entry below: #83 was NOT live from 2026-11-17. The CI run for `8c29316` (2026-11-18 00:19Z) timed out after 21 minutes in "Deploy to Fly" and rolled back, so v35 never served: v36 (2026-11-18 00:40Z) re-used the v34 image built from `ca5af80` on 2026-11-13. Until v37, production served the 2026-11-13 web tree.
- Verified live in a real browser: the landing page injects `<script data-domain="meetingmind.org" src="https://guagemint.com/js/script.js">` (absent from server HTML by design: next/script afterInteractive); `/privacy` and `/auth` load none (the share page and dashboard were checked before merge); the privacy page carries one sentence about Gaugemint; the Play links carry `referrer=utm_source%3Dmeetingmind_web...`. The site is registered in the Gaugemint ops account; the script honours Do Not Track and Global Privacy Control.

## 2026-11-20 Android 1.7.12 (versionCode 65): seven added UI languages, staged 20%
- Play production: 1.7.12 (65) `inProgress` at userFraction 0.2; 1.7.11 (64) remains `completed`. Read back from the production track after commit.
- Tag `play/1.7.12-65` on main SHA `5068f1dbdc1826895a60045ba6bdd357746e33c5` (PR #87, squash). AAB sha256 `0c582cb81ee210fb030c824c1966107e69fbc01eefdfd3930edb030921d5b0df`.
- Shipped: Czech, Greek, Finnish, Hungarian, Romanian, Swedish and Ukrainian UI (#81), the hard-coded-English-to-strings.xml sweep (#85, ~40 Kotlin files), locale-aware dates, a disabled `AppLocalesMetadataHolderService` manifest entry, and a hard-coded-string guard test. No permission, SDK, target or dependency changes vs `play/1.7.11-64`. Machine translations, owner-accepted.
- Verified: `testDebugUnitTest` 257 tests, 0 failures; `lintDebug` 0 errors; `bundleRelease` signed with the upload key (jarsigner verified); merged manifest versionCode 65 / versionName 1.7.12; Play edit validated before commit.
- NOT verified: no Play-signed install on a device, no manual check of the 7 new languages in the running app, no crash/ANR review yet, no check of the notification, auth-error and VoIP strings that moved into resources.
- Rollback: a completed release cannot be halted. Halt the staged 65 release while it is below 100%, or ship a higher versionCode built from `play/1.7.11-64`.
- Promotion to 100% needs 24-48h of crash/ANR review in Play Console vitals first. Not promoted.

## 2026-11-17 Web: install-referrer tag on the Play link (#83)
- `web/src/lib/playLinks.ts`: `referrer=utm_source=meetingmind_web&utm_medium=web&utm_campaign=<download|llms>`. Convention: growth-research/LINK-CONVENTION.md.
- Verified live: the Download section link and `llms.txt` carry the tag; tagged URL returns HTTP 200 on play.google.com.
