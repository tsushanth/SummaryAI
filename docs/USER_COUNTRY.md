# Real-user country (profiles.country)

Status: DRAFT, nothing applied, nothing deployed, flag off. Written 2026-11-30.

Meeting Mind records no country for its users today, so we cannot say where the people who use it are (Play's install report is the only source, and 173 of its 397 "active" devices are a March paid burst in Nigeria). This adds one coarse, server-side field per account: a two-letter country code and where it came from. Nothing else.

## What is stored

| Column (table `profiles`) | Meaning |
|---|---|
| `country` | ISO 3166-1 alpha-2, upper case, e.g. `RU`. NULL until known. |
| `country_source` | `header`, `sim`, `network`, `ip` or `region` (see below). |
| `country_updated_at` | When the stored country or source last changed. |

Never stored, anywhere: an IP address, a city, coordinates, a user agent, or the raw header values. The IP address is read from the request, looked up in a local file, and dropped. It is not written to the database, to a log, to a cache key, to the failure reporter or to a metric. A test scans the modules for console calls that mention an address.

## What exists today (checked 2026-11-30; database read with SELECT only)

- **No country anywhere for real users.** `profiles` has 668 rows and no country column. `activation_events` has 303 rows (platform web, android, their `_test` twins, and the server's own phone events); only the server's own phone-test events carry a `country` property. The Gaugemint counter on the public home page records a country for page visits (privacy page says so), but that is visits, not accounts.
- **Supabase Auth already holds an IP per sign-in session.** `auth.sessions` has 1,018 rows, every one with an `ip`, covering 644 of the 668 accounts (477 accounts that `public.test_accounts()` does not list). This is not new data and this change does not touch it; it means a one-off backfill from those addresses is possible (not done, see "Backfill").
- **Fly adds no country header.** Fly-Client-IP (the client address as Fly's proxy sees it), Fly-Region (the edge location, not the user's country), X-Forwarded-For, X-Forwarded-Proto and Via are what Fly documents (https://fly.io/docs/networking/request-headers/). Nothing is in front of Fly: `meetingmind.org`, `summary-ai-backend.fly.dev` and `meeting-mind-web.fly.dev` all answer from `server: Fly` with `via: 2 fly.io`, no Cloudflare, so `CF-IPCountry` does not exist for us. Moving a domain behind Cloudflare would make it available (`USER_COUNTRY_TRUSTED_HEADER`).
- **The backend's `trust proxy` is `true`**, so `req.ip` is the left-most `X-Forwarded-For` entry, which a client can set. The new code never uses it; it reads only `Fly-Client-IP`, which Fly's proxy sets. (`lib/shareToken.ts` makes the same choice for share-link rate limits.)
- **The Android app already sends country signals**, on `/api/phone/*` requests only: `x-mm-sim-country`, `x-mm-network-country`, and `x-mm-device-region` (the phone's language region, sent only when there is no SIM and no network). `TelephonyManager.simCountryIso` and `networkCountryIso` need no permission and the app already reads them. The app calls `GET /api/phone/status` on every start and resume for every signed-in user, even though phone calls are switched off, and the server answers it behind `authenticate`, so the headers reach the server today and are used for nothing when calls are off. They exist only in builds from 1.7.16 on; 1.7.16 and 1.7.17 were internal, so production users have them from 1.7.18 (71, 100% since 2026-11-27) and 1.7.19 (72, 20%). Older builds send nothing. The app sends no time zone and no app-language header anywhere I could find; I did not add any. **No Android change is needed or included.**
- **Web users** are seen by the API with their own address: the web app calls the API straight from the browser (`NEXT_PUBLIC_API_URL`), and the only server-side API call (share pages) is unauthenticated.
- **Logs.** The failure reporter sends a message, stack, route path and opaque user id: no address. But `morgan('combined')` writes the connecting address (`:remote-addr`, i.e. `req.ip`) of every request to the Fly log stream. That already happens; this change adds nothing to it and I did not alter it. The privacy page does not mention server access logs. Whether to drop the address from the access log (a one-line change) is for the owner.
- Meta and TikTok SDKs in the Android app already receive "approximate location through your IP address" (privacy page).

## Where the country comes from (best first)

A worse source never replaces a better one; a better one replaces a worse one; the same source replaces its own value only when the country changed.

| Source | Where | Needs |
|---|---|---|
| `header` | A header a CDN overwrites (`USER_COUNTRY_TRUSTED_HEADER`, e.g. `cf-ipcountry`). Placeholders `XX`, `T1` are ignored. | Nothing in front of Fly today, so unset. Never set it unless a CDN really overwrites that header, otherwise any client can forge it. |
| `sim` | `x-mm-sim-country` from the app | App 1.7.18 or later, a SIM |
| `network` | `x-mm-network-country` | same |
| `ip` | `Fly-Client-IP` looked up offline in DB-IP "IP to Country Lite" | `USER_COUNTRY_IP_DB` |
| `region` | `x-mm-device-region`, the phone's language region. Low confidence: an English-speaking phone in Moscow says `US`. | App 1.7.18+ |

Why SIM before IP: a VPN is common in the countries we care about (Russia, Uzbekistan); the address would show the VPN's country, the SIM shows where the person lives. The cost is that a roaming traveller keeps the SIM country. `country_source` is stored so any report can filter to a source.

Not done on purpose: reading anything that needs a permission, adding an SDK, sending a time zone, using a third-party geolocation API (that would send every address to a vendor).

## IP lookup: database and licence

Chosen: **DB-IP "IP to Country Lite"**, https://db-ip.com/db/download/ip-to-country-lite. Free, no account, no key. Quoted from that page (2026-11-30): "The free IP to Country Lite database by DB-IP is licensed under a Creative Commons Attribution 4.0 International License. You are free to use this IP to Country Lite database in your application, provided you give attribution to DB-IP.com for the data. In the case of a web application, you must include a link back to DB-IP.com on pages that display or use results from the database." with the snippet `<a href='https://db-ip.com'>IP Geolocation by DB-IP</a>`. Updated monthly (November 2026: 732,796 ranges, 4.6 MB gzipped, 32 MB as CSV). The page's own accuracy index for the Lite country file is 81 (the paid country file is 93). Two things follow:
1. **Attribution is required.** The link belongs on a public page that fits "use results from the database": the privacy page is the natural place (proposed text below). Owner approval needed to edit the live page; this change does not.
2. It is less accurate than the paid file. A check of well known public addresses: 8.8.8.8 US, 77.88.8.8 RU, 1.1.1.1 AU, but Google's anycast 2001:4860:4860::8888 came out CA. Mobile carriers, VPNs, satellite and corporate networks will be wrong for some people. Treat `ip` as "good for the share per country, not for any one person".

Alternative not used: MaxMind GeoLite2 Country. A MaxMind account and licence key are required to download it, its EULA requires deleting databases within 30 days of a new release, and downloads are limited to 30 a day (https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/). Better accuracy than the Lite file, but it needs a key from the owner and a reader library; the loader here reads the DB-IP CSV format only. If the owner prefers it, that is a separate small change.

How the file reaches the server (`USER_COUNTRY_IP_DB`):
- `auto`: on startup the server downloads this month's file (or last month's if this month's is not out yet) from `https://download.db-ip.com/free/` into the temp directory (`USER_COUNTRY_DB_DIR` to change), checks it (size, at least 50,000 IPv4 ranges), and re-checks once a day so a new month is picked up. Uses the file on disk when there is one. No key. The download needs outbound HTTPS from the Fly machine. It is not checksum-verified (DB-IP publishes checksums on the web page only); it is parsed as data, never executed, and a bad file is rejected without replacing a good one.
- A path (a file on a Fly volume, or baked into the image): used as given, `.csv` or `.csv.gz`.
- Unset: no IP source; only `header`, `sim`, `network`, `region` are used.

Cost: loading takes about 1.4 s of CPU in the background after boot and peaks near 300 MB RSS while parsing (the machine has 2 GB), then holds about 10 MB. A lookup takes about 0.25 microseconds.

## Safety properties

- Off by default (`USER_COUNTRY_ENABLED` must be exactly `true`). Off: the auth middleware reads one environment variable and returns; nothing is scheduled or read.
- Never breaks a request. `observe()` returns at once; the lookup and database work run in a `setImmediate` callback after the request's own code has moved on; every error is swallowed. A test makes the store throw, the scheduler throw, the lookup throw and the flag throw, and checks the request still answers as before.
- Load: per user, per source, per day, per process: at most one lookup and one `profiles` read, and a write only when the stored value would change. After 5 failures in a row it pauses for 10 minutes; if the columns do not exist (migration not applied) it pauses 15 minutes with one log line.
- Works before the migration is applied (it just pauses), and after rollback.
- The columns are not in the client's write grant (031), so a user cannot set their own country; the service role writes them. The user can read their own row, which is their own data. Account deletion removes it with the profile row.

## Turning it on (deploy order; nothing here has been done)

1. Merge the migration PR; **apply `041_profile_country.sql`** to the MeetingMind project (`mlofjzlmncgnhxbiuemf`), normally by asking session -af. Rollback: `rollbacks/041_profile_country_down.sql`.
2. Merge the backend PR and deploy it from `main`. With no env set this changes nothing.
3. Phase 1, device signals only: `flyctl secrets set USER_COUNTRY_ENABLED=true -a summary-ai-backend`. Setting a secret restarts the machine: do it when no meeting bot, coach session or phone call is open. This collects nothing new (the headers already arrive) and no IP is touched. Coverage: signed-in users on app 1.7.18+ who opened the app after this, which is probably a minority today (not measured).
4. Phase 2, adds the IP lookup for everyone including web: needs the privacy text below approved and live first. `flyctl secrets set USER_COUNTRY_IP_DB=auto -a summary-ai-backend` (another restart).
5. Read the counts with `docs/user-country-counts.sql`. The first useful numbers come after users next sign in or open the app, not instantly.

Off switches: unset `USER_COUNTRY_ENABLED` (stops everything), or unset `USER_COUNTRY_IP_DB` (stops only the address lookup). Nothing to secure: no key is involved.

Environment summary: `USER_COUNTRY_ENABLED` (true/off), `USER_COUNTRY_IP_DB` (`auto`, a path, or unset), `USER_COUNTRY_DB_DIR` (download folder, default temp), `USER_COUNTRY_TRUSTED_HEADER` (unset today).

## Privacy policy and Play Data safety (decision for the owner)

**Does recording a country derived from an IP address need a change?**

- *Privacy policy (web/src/app/privacy/page.tsx, last updated 2026-11-27): yes, a small one.* Today it says country is collected for phone calls (SIM, network, region) and for website visits (Gaugemint), and that Meta and TikTok get approximate location from the IP address. It does not say we keep a country on the account for our own counts, or that we look an address up on our server. Proposed text, **needs the owner's OK before anyone edits the live page**. New bullet under "Information Collected Automatically":

  > Country: We keep a two-letter country code on your account so we can tell which countries Meeting Mind is used in. We take it from the country of your SIM card or mobile network or your phone's region setting when the app sends them, or from the approximate location of your internet connection, which our server looks up from a country list and then discards. We store only the country code, never your IP address or a more precise location. We use it for our own counts, to decide which languages and features to work on.

  And one line in the third-party list (this is DB-IP's attribution requirement):

  > IP Geolocation by DB-IP (db-ip.com): a country list we use on our own server; no data is sent to DB-IP.

  with the link `<a href='https://db-ip.com'>IP Geolocation by DB-IP</a>`. Also bump "Last updated".
- *Play Data safety: probably no change, with one caveat.* The export from 2026-11-27 (`meetingmind-release-1.7.18/datasafety-1127.csv`) already declares **Location / Approximate location**: collected and shared, required (cannot be turned off), purposes App functionality, Analytics and Advertising. A country code is coarser than anything Google's "approximate location" example gives (a city), so declaring it is the conservative reading, and it is already declared with Analytics as a purpose. The caveat: I could not check how Google classifies a country derived from an IP address; if the owner wants certainty, ask Play support or leave the declaration as is, which already covers it. Our own storage is "collected", not "shared".
- Phase 1 alone (device signals) uses data the app already sends and the policy already discloses for phone calls; the policy sentence still needs widening because the stated purpose there is phone calls only. Phase 2 (IP) is the change that needs the text live first.

## Reading the numbers

`docs/user-country-counts.sql` (read-only, run in the SQL editor): accounts by country, new accounts per week by country, people who recorded per week by country, and accounts by source. Real accounts only (`public.test_accounts()` removed), every cell has at least 5 people, smaller cells are folded into one "other" row that is itself hidden below 5. It needs 039 (applied) and 041.

Do not read more into it than it says: it is the country of accounts that signed in after the flag went on, by the best source we got for each; a VPN, a roaming SIM or a language setting can be wrong for individuals; and the numbers are small (about 142 accounts signed in over the last 30 days).

## Backfill (not done)

`auth.sessions.ip` holds an address for 644 of the 668 accounts. A one-off script could look those up in the same file and fill `country` with source `ip` for people who have not signed in since. It needs the database password or a SECURITY DEFINER function (`auth` is not exposed by the API), and it reads individual addresses, so it was not written or run here. Ask if wanted.

## Tests

In the backend PR: `backend/test/geo-country.test.ts` (parser and lookup with documentation address ranges, file loading, the download), `user-country.test.ts` (sources, precedence, once a day, failures, flag off, the address never kept), `user-country-wiring.test.ts` (the auth middleware and the Supabase store against a stub). In the migration PR: `user-country-sql.test.ts` (migration, rollback, the client write grant and the count queries on a throwaway local Postgres; skipped where there is none).
