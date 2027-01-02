-- Attendee recap emails (services/attendeeRecap.ts). PENDING OWNER APPROVAL 2026-12-28: NOT APPLIED. Additive only.
-- All three tables: RLS on, no policies for anon/authenticated except the owner's read of their own runs; only the
-- backend (service role) writes. No summary text and no plain email addresses are stored: recipients are kept as the
-- SHA-256 of the lower-cased address, which is enough for idempotency, the daily cap and the opt-out list.

BEGIN;

-- One row per recording: claimed before anything is sent, so a recap runs at most once per recording.
create table if not exists public.attendee_recap_runs (
  recording_id    uuid primary key references public.recordings(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  meeting_id      uuid references public.meetings(id) on delete set null,
  status          text not null check (status in ('running', 'sent', 'no_recipients', 'over_cap', 'daily_cap', 'no_attendees', 'calendar_unavailable', 'failed')),
  recipient_count integer not null default 0,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists attendee_recap_runs_user_idx on public.attendee_recap_runs(user_id, created_at desc);

-- One row per email attempt.
create table if not exists public.attendee_recap_sends (
  id              uuid primary key default gen_random_uuid(),
  recording_id    uuid not null references public.recordings(id) on delete cascade,
  user_id         uuid not null references auth.users(id) on delete cascade,
  meeting_id      uuid references public.meetings(id) on delete set null,
  recipient_hash  text not null check (recipient_hash ~ '^[0-9a-f]{64}$'),
  status          text not null check (status in ('sent', 'failed')),
  created_at      timestamptz not null default now(),
  unique (recording_id, recipient_hash)
);
create index if not exists attendee_recap_sends_user_created_idx on public.attendee_recap_sends(user_id, created_at desc);

-- People who unsubscribed from every MeetingMind recap. Not tied to an account: recipients usually have none.
create table if not exists public.attendee_recap_optouts (
  email_hash      text primary key check (email_hash ~ '^[0-9a-f]{64}$'),
  created_at      timestamptz not null default now()
);

alter table public.attendee_recap_runs enable row level security;
alter table public.attendee_recap_sends enable row level security;
alter table public.attendee_recap_optouts enable row level security;

drop policy if exists attendee_recap_runs_select on public.attendee_recap_runs;
create policy attendee_recap_runs_select on public.attendee_recap_runs for select using (auth.uid() = user_id);

revoke all on public.attendee_recap_sends from anon, authenticated;
revoke all on public.attendee_recap_optouts from anon, authenticated;

COMMIT;
