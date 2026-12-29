# Data Segregation Policy

## Overview

Meeting Mind (formerly SummaryAI) implements complete data segregation between Google Calendar data and AI processing services to comply with Google OAuth verification requirements.

## Architecture

### Data Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────────┐
│                          USER FLOW                                       │
└─────────────────────────────────────────────────────────────────────────┘

1. Calendar Sync Flow (Google Calendar API → Our Database)
   ┌──────────────────┐      ┌─────────────────────┐      ┌──────────────┐
   │  Google Calendar │ ──── │  Meeting Mind API   │ ──── │   Database   │
   │       API        │      │  (calendar.ts)      │      │  (Supabase)  │
   └──────────────────┘      └─────────────────────┘      └──────────────┘
                                      │
                                      ▼
                             Data Stored:
                             ✗ Event title (NOT stored)
                             ✗ Event description (NOT stored)
                             ✓ Join URL (for bot dispatch)
                             ✓ Start/end times (scheduling)
                             ✓ Timezone (display)
                             ✓ Event ID (sync tracking)

                             Generated:
                             ✓ Generic title: "Zoom Meeting - Jan 15"

2. Meeting Recording Flow (Meeting → AI Processing)
   ┌──────────────────┐      ┌─────────────────────┐      ┌──────────────┐
   │  Video Meeting   │ ──── │   Recall.ai Bot     │ ──── │ Audio/Video  │
   │ (Zoom/Teams/etc) │      │  (records meeting)  │      │   File       │
   └──────────────────┘      └─────────────────────┘      └──────────────┘
                                                                  │
                                                                  ▼
                                                    ┌─────────────────────┐
                                                    │   AI Processing     │
                                                    │ (Deepgram, OpenAI)  │
                                                    └─────────────────────┘
                                                                  │
                                                    Data Processed:
                                                    ✓ Meeting audio (from bot)
                                                    ✗ Google Calendar data (NEVER)
```

## Implementation Details

### What Google Calendar Data Is Used

| Data Field | Stored | Used For | Sent to AI |
|------------|--------|----------|------------|
| Event Title (summary) | ❌ NO | N/A | ❌ NO |
| Event Description | ❌ NO | N/A | ❌ NO |
| Attendee List | ❌ NO (only a one-way SHA-256 hash of each address it emailed) | **Pending Google approval, off in production:** the attendee recap email, only for an account that turned it on (see below). Live today: not used | ❌ NO |
| Join URL | ✅ YES | Bot dispatch | ❌ NO |
| Start/End Time | ✅ YES | Scheduling | ❌ NO |
| Timezone | ✅ YES | Time display | ❌ NO |
| Event ID | ✅ YES | Sync tracking | ❌ NO |
| Event ETag | ✅ YES | Change detection | ❌ NO |

### Generic Title Generation

Instead of storing Google Calendar event titles, we generate generic titles:

```typescript
// Example from calendar.ts
const meetingDate = new Date(scheduledStart);
const genericTitle = `${platform} Meeting - ${meetingDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

// Results in titles like:
// "Zoom Meeting - Jan 15"
// "Google Meet Meeting - Feb 3"
// "Teams Meeting - Mar 22"
```

### AI Processing Pipeline

The AI services (Deepgram for transcription, OpenAI for summarization) ONLY receive:

1. **Audio/video content** - Captured by the Recall.ai bot during the actual meeting
2. **Transcript text** - Generated from audio by Deepgram
3. **Speaker segments** - Identified from audio by Deepgram

The AI services NEVER receive:
- Google Calendar event titles
- Google Calendar event descriptions
- Google Calendar attendee information
- Any metadata from Google Calendar API

### Code References

- **Calendar sync**: `backend/src/routes/calendar.ts`
  - Lines 919-966: Google Calendar sync with data segregation
  - Lines 1042-1089: Microsoft Calendar sync with data segregation

- **AI Processing**: `backend/src/services/processingService.ts`
  - Lines 372-445: Summary generation (only uses transcript)

## Verification

To verify data segregation:

1. **Database Check**: Query the `meetings` table for calendar-sourced meetings:
   ```sql
   SELECT title, description, source
   FROM meetings
   WHERE source = 'calendar';
   ```
   - All titles should be generic (e.g., "Zoom Meeting - Jan 15")
   - All descriptions should be NULL

2. **Log Check**: The AI processing logs only show transcript content being processed, never calendar metadata.

3. **Code Review**: Search for any usage of `event.summary`, `event.description`, or `event.subject` - all should be replaced with generic titles.

## Compliance Statement

Meeting Mind complies with Google OAuth verification requirements by:

1. **Not storing** Google Calendar event titles, descriptions, or attendee information
2. **Not sending** any Google Calendar data to third-party AI services
3. **Only using** join URLs from calendar events for the sole purpose of dispatching recording bots
4. **Generating** meeting audio/video content independently through the bot's recording of the actual meeting
5. **Processing** only user-generated content (meeting recordings) through AI services

The AI summarization feature processes content that users create during their meetings, not content obtained from Google APIs.

## Attendee recap email: PENDING GOOGLE APPROVAL, not live (updated 2026-12-29)

Status: built behind three locks and **off in production**. It must stay off until (1) the owner approves the texts,
(2) the privacy policy at kreativekoala.llc/privacy says what is below, and (3) Google approves the updated data-use
justification for `calendar.readonly` / `calendar.events.readonly` on project summaryai-483115. The January 2026
verification was approved on the statement "Data We Do NOT Use: ... Attendee information", so turning this on before
step (3) would contradict what Google approved.

Locks: server switch `ATTENDEE_RECAP_ENABLED` / `ATTENDEE_RECAP_TESTER_IDS` (unset = off, checked before any calendar
read); per-account setting `profiles.preferences.attendee_recap` (default off; the app shows the switch only while the
server switch is on for that account); the send refuses to run without `ATTENDEE_RECAP_UNSUBSCRIBE_SECRET`.

What it does, only when the user turned it on:

| Step | Google/Microsoft calendar data | Stored | Sent to AI |
|------|-------------------------------|--------|------------|
| Summary of a calendar meeting is ready | `events.get` (Google) or `/me/events/{id}` (Microsoft) for that one event, with the read-only scopes already granted | ❌ NO | ❌ NO |
| Pick recipients | Attendee email, response status (declined are dropped), resource/room flag, `self` flag, organizer email | ❌ NO, held in memory for the run only | ❌ NO |
| Send | One email per attendee through Resend (our email processor), Reply-To the user | Resend receives the address to deliver the email | ❌ NO |
| Log | SHA-256 of each address + send status, for idempotency, caps and opt-out | ✅ hash only, never the address | ❌ NO |
| Opt-out | Unsubscribe link / RFC 8058 one-click | ✅ SHA-256 of the address in `attendee_recap_optouts` | ❌ NO |

Still true after this change: event titles and descriptions are never read or stored (the email uses the recording's own
title), no calendar data is sent to an AI service, and the email body (summary, key points, action items) comes only
from the meeting audio. Limits: calendar meetings only, at most 15 recipients per meeting (more = no send), at most
100 recap emails per account per 24 hours.

Code: `services/attendeeRecap.ts` (rules), `services/attendeeRecapAdapters.ts` (calendar reads, Resend),
`lib/attendeeRecapEmail.ts` (template), `routes/attendeeRecap.ts` (setting + unsubscribe),
migration `057_attendee_recap.sql`.
