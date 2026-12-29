# Bot plan and next-meeting prompt

Free for everyone: recording, transcripts, summaries and 120 meeting-bot minutes a month. The paid plan adds bot time only:
480 minutes a month, the free 120 included, for $14.99 a month (the price in Google Play, which the app shows as Google reports it). It is offered only when the free bot minutes are used up (Android). Months are
calendar months in UTC; unused minutes do not carry over.

## Switches (backend, all off by default)

| Variable | Effect |
|---|---|
| `BOT_PLAN_ENABLED` | `true`: the plan is offered to everyone who reaches the limit |
| `BOT_PLAN_TESTER_IDS` | account ids that get the offer while the switch above is off |
| `NEXT_MEETING_PROMPT_ENABLED` | `true`: after a good summary the app offers, once, to record the next meeting |
| `NEXT_MEETING_PROMPT_TESTER_IDS` | account ids that get the prompt while the switch above is off |
| `BOT_PLAN_MONTHLY_CAP_MINUTES` | plan minutes, default 480; a bad value means the default, never "no limit" |

The app asks `GET /api/bot-allowance`; there is no build flag, so switching off works at once for installed apps. Switching the
plan off stops the offer only: a verified purchase keeps its minutes.

## Order

1. Apply `backend/supabase/migrations/044_bot_plan.sql` (undo: `rollbacks/044_bot_plan_down.sql`).
2. Deploy the backend. Nothing changes for anyone while the switches are off.
3. Release the Android app.
4. Put one account in `BOT_PLAN_TESTER_IDS`, buy with a Google Play licence tester account, check the row in
   `bot_plan_purchases` and that the allowance says 480.
5. Switch on for everyone.

## Who is paid

The server asks Google about the purchase token (`services/botPlan.ts`). The `x-subscription-active` header is never used for
bot time. Paid profiles from before 2026-12-15 keep bot time without a limit; later ones get the plan limit.

## Counts

`activation_events`, names `bot_plan_step` and `next_meeting_step`, the step in `props.step`, one person = one `user_id`.

The bot-allowance notifications (Android, FCM type `bot_allowance`) add two `bot_plan_step` steps: `push_shown` (props `kind` =
`refused` | `warn80`) when the phone shows one, and `push_tapped` (props `kind`, `via` = `upgrade` | `body`) when it opens the
app. The offer they open counts as `offer_shown` with `source` = `push_refused` | `push_warn80`.

```sql
-- Plan: people per step, last 30 days. Share who buy = bought / offer_shown.
select props->>'step' as step, count(distinct user_id) as people, count(*) as times
  from activation_events
 where name = 'bot_plan_step' and created_at > now() - interval '30 days'
   and coalesce(props->>'test', '') <> 'true' and user_id not in (select user_id from test_accounts())
 group by 1 order by 2 desc;

-- Prompt: people per step and variant (record = a meeting was offered, connect = connect a calendar).
select props->>'variant' as variant, props->>'step' as step, count(distinct user_id) as people
  from activation_events
 where name = 'next_meeting_step' and created_at > now() - interval '30 days'
   and coalesce(props->>'test', '') <> 'true' and user_id not in (select user_id from test_accounts())
 group by 1, 2 order by 1, 3 desc;

-- Prompt: did the bot then join the meeting that was accepted?
select count(distinct e.user_id) as scheduled,
       count(distinct e.user_id) filter (where r.joined_at is not null) as bot_joined
  from activation_events e
  left join bot_runs r on r.meeting_id::text = e.props->>'meeting' and r.user_id = e.user_id
 where e.name = 'next_meeting_step' and e.props->>'step' = 'scheduled'
   and e.user_id not in (select user_id from test_accounts());
```

Steps, plan: `limit_refused` (server, a bot was refused), `limit_seen` (the app showed that the minutes are used up),
`offer_shown`, `buy_tapped`, then one of `bought` (server, confirmed by Google), `store_cancelled`, `store_error`,
`store_pending`, `store_unavailable`, `confirm_failed`.
Steps, prompt: `shown`, `accepted`, `dismissed`, then `scheduled` or `schedule_failed`.
