// Attendee recap (pending owner approval): recipient rule, cap, idempotency, opt-out, the switch-off path, the
// unsubscribe token, the email template and the provider attendee parsers. A fake email client sends nothing.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb } from './helpers-fakeDb.js';

let db = new FakeDb();
let authedUser = 'user-1';
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { id: authedUser, email: 'owner@example.com' }; next(); },
}));

vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test', WEB_APP_URL: 'https://meetingmind.org', SERVICE_URL: 'https://api.test' } }));
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: { from: (t: string) => db.from(t) } }));
vi.mock('../src/lib/email.js', () => ({ sendEmail: async () => { throw new Error('real email client must never be called in tests'); } }));

import {
  selectRecipients,
  runAttendeeRecap,
  emailHash,
  unsubscribeToken,
  verifyUnsubscribeToken,
  RECAP_MAX_RECIPIENTS,
  RECAP_MAX_SENDS_PER_USER_PER_DAY,
  type AttendeeRecapDeps,
  type CalendarAttendee,
  type RecapContext,
  type RecapEmail,
} from '../src/services/attendeeRecap.js';
import { renderAttendeeRecapEmail, attendeeRecapSubject, RECAP_POSTAL_ADDRESS } from '../src/lib/attendeeRecapEmail.js';
import { googleAttendees, graphAttendees } from '../src/services/attendeeRecapAdapters.js';
import { hasAttendeeRecap } from '../src/config/featureFlags.js';

const OWNER = 'owner@example.com';
const people = (n: number, domain = 'example.org'): CalendarAttendee[] =>
  Array.from({ length: n }, (_, i) => ({ email: `person${i}@${domain}`, response: 'accepted' }));

describe('selectRecipients', () => {
  it('keeps people, drops rooms, bots, declined, invalid, duplicates; owner gets one copy first', () => {
    const sel = selectRecipients({
      attendees: [
        { email: 'Owner@Example.com', self: true },
        { email: 'a@client.com', response: 'accepted' },
        { email: 'A@CLIENT.COM', response: 'accepted' },
        { email: 'b@client.com', response: 'needsAction' },
        { email: 'c@client.com', response: 'declined' },
        { email: 'room-1@resource.calendar.google.com' },
        { email: 'boardroom@client.com', resource: true },
        { email: 'fred@fireflies.ai' },
        { email: 'bot@meetingmind.org' },
        { email: 'not-an-email' },
        { email: 'owner-alias@work.com' },
      ],
      ownerEmails: [OWNER, 'owner-alias@work.com'],
      optedOut: new Set(),
    });
    expect(sel.recipients).toEqual([OWNER, 'a@client.com', 'b@client.com']);
    expect(sel.counts).toMatchObject({ owner: 2, duplicate: 1, declined: 1, resource: 1, nonPerson: 3, invalid: 1 });
  });

  it('owner listed twice under different case is still one copy', () => {
    const sel = selectRecipients({ attendees: [{ email: 'OWNER@example.com' }, { email: 'owner@example.com' }, { email: 'x@y.com' }], ownerEmails: [OWNER], optedOut: new Set() });
    expect(sel.recipients.filter((r) => r === OWNER)).toHaveLength(1);
    expect(sel.recipients).toEqual([OWNER, 'x@y.com']);
  });

  it('sends nothing when the owner is the only person', () => {
    expect(selectRecipients({ attendees: [{ email: OWNER, self: true }, { email: 'room@resource.calendar.google.com' }], ownerEmails: [OWNER], optedOut: new Set() }).recipients).toEqual([]);
  });

  it('cap: exactly the cap sends, one over sends to nobody', () => {
    const at = selectRecipients({ attendees: people(RECAP_MAX_RECIPIENTS), ownerEmails: [OWNER], optedOut: new Set() });
    expect(at.skip).toBeUndefined();
    expect(at.recipients).toHaveLength(RECAP_MAX_RECIPIENTS + 1); // + owner copy
    const over = selectRecipients({ attendees: people(RECAP_MAX_RECIPIENTS + 1), ownerEmails: [OWNER], optedOut: new Set() });
    expect(over).toMatchObject({ recipients: [], skip: 'over_cap' });
  });

  it('opted-out people are left out and do not count toward the cap', () => {
    const list = people(RECAP_MAX_RECIPIENTS + 1);
    const sel = selectRecipients({ attendees: list, ownerEmails: [OWNER], optedOut: new Set([emailHash(list[0].email)]) });
    expect(sel.skip).toBeUndefined();
    expect(sel.recipients).not.toContain(list[0].email);
    expect(sel.counts.optedOut).toBe(1);
  });

  it('an opted-out owner gets no copy', () => {
    const sel = selectRecipients({ attendees: [{ email: 'x@y.com' }], ownerEmails: [OWNER], optedOut: new Set([emailHash(OWNER)]) });
    expect(sel.recipients).toEqual(['x@y.com']);
  });

  it('extra excluded addresses (ATTENDEE_RECAP_EXCLUDE_EMAILS) are dropped', () => {
    const sel = selectRecipients({ attendees: [{ email: 'x@y.com' }, { email: 'notes@ourbot.com' }], ownerEmails: [OWNER], optedOut: new Set(), excluded: ['Notes@OurBot.com', ''] });
    expect(sel.recipients).toEqual([OWNER, 'x@y.com']);
  });
});

describe('unsubscribe token', () => {
  it('round-trips, carries only the hash, and rejects tampering or a missing secret', () => {
    const t = unsubscribeToken('X@Y.com', 's3cret');
    expect(t).not.toContain('x@y.com');
    expect(verifyUnsubscribeToken(t, 's3cret')).toBe(emailHash('x@y.com'));
    expect(verifyUnsubscribeToken(t, 'other')).toBeNull();
    expect(verifyUnsubscribeToken(t, undefined)).toBeNull();
    expect(verifyUnsubscribeToken(`${'0'.repeat(64)}.${t.split('.')[1]}`, 's3cret')).toBeNull();
    expect(verifyUnsubscribeToken('garbage', 's3cret')).toBeNull();
  });
});

// ── Orchestration with fakes ────────────────────────────────────────────────

function harness(over: Partial<{ ctx: Partial<RecapContext> | null; feature: boolean; attendees: CalendarAttendee[] | null; optedOut: string[]; sentToday: number; secret: string | undefined; failFor: string[] }> = {}) {
  const sent: RecapEmail[] = [];
  const logs: Array<{ recipientHash: string; status: string }> = [];
  const runs = new Map<string, string>();
  const optOuts = new Set(over.optedOut ?? []);
  let attendeeReads = 0;
  const ctx: RecapContext | null = over.ctx === null ? null : {
    recordingId: 'rec-1', userId: 'user-1', meetingId: 'meet-1', recordingStatus: 'completed', title: 'Weekly sync',
    startedAt: '2026-12-28T13:00:00Z', timezone: 'America/Los_Angeles', durationSeconds: 1800,
    calendar: { connectionId: 'conn-1', eventId: 'evt-1' }, ownerEmails: [OWNER], ownerName: 'Pat Owner', preferenceOn: true,
    ...(over.ctx ?? {}),
  };
  const deps: AttendeeRecapDeps = {
    env: { ATTENDEE_RECAP_UNSUBSCRIBE_SECRET: 'secret' in over ? over.secret : 'test-secret' },
    hasFeature: () => over.feature ?? true,
    loadContext: async () => ctx,
    loadSummary: async () => ({ summary: 'We agreed the plan.', keyPoints: ['Plan agreed'], actionItems: ['Send deck (Sam)'] }),
    fetchAttendees: async () => { attendeeReads++; return over.attendees === undefined ? [{ email: OWNER, self: true }, { email: 'a@client.com' }, { email: 'b@client.com' }] : over.attendees; },
    optedOutHashes: async (hashes) => new Set(hashes.filter((h) => optOuts.has(h))),
    sendsInLastDay: async () => over.sentToday ?? 0,
    claimRun: async (c) => { if (runs.has(c.recordingId)) return false; runs.set(c.recordingId, 'running'); return true; },
    finishRun: async (id, status) => { runs.set(id, status); },
    createNotesLink: async () => 'https://meetingmind.org/share/TOKEN',
    logSend: async (row) => { logs.push({ recipientHash: row.recipientHash, status: row.status }); },
    sendEmail: async (e) => { if (over.failFor?.includes(e.to)) throw new Error('provider said no'); sent.push(e); },
    render: renderAttendeeRecapEmail,
    subject: attendeeRecapSubject,
    webAppUrl: 'https://meetingmind.org',
    serviceUrl: 'https://api.test',
    log: () => undefined,
  };
  return { deps, sent, logs, runs, attendeeReads: () => attendeeReads };
}

describe('runAttendeeRecap', () => {
  it('switch off: nothing is read or sent', async () => {
    const h = harness({ feature: false });
    const loadContext = vi.spyOn(h.deps, 'loadContext');
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'switch_off' });
    expect(loadContext).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
    expect(h.runs.size).toBe(0);
  });

  it('account setting off (the default): nothing is sent', async () => {
    const h = harness({ ctx: { preferenceOn: false } });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'preference_off' });
    expect(h.sent).toHaveLength(0);
    expect(h.attendeeReads()).toBe(0);
  });

  it('no unsubscribe secret: refuses to send (no recap without an opt-out)', async () => {
    const h = harness({ secret: undefined });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'no_unsubscribe_secret' });
  });

  it('pasted-link meeting (no calendar event): nothing is sent', async () => {
    const h = harness({ ctx: { calendar: null } });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'not_calendar' });
  });

  it('summary not ready: nothing is sent and no run is claimed', async () => {
    const h = harness({ ctx: { recordingStatus: 'summarizing' } });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'not_ready' });
    expect(h.runs.size).toBe(0);
  });

  it('another account cannot trigger a recap for this recording', async () => {
    const h = harness();
    expect(await runAttendeeRecap('rec-1', 'someone-else', h.deps)).toEqual({ done: false, reason: 'not_found' });
  });

  it('sends one email per person with their own unsubscribe link and headers; logs only hashes', async () => {
    const h = harness();
    const out = await runAttendeeRecap('rec-1', 'user-1', h.deps);
    expect(out).toEqual({ done: true, status: 'sent', sent: 3, failed: 0 });
    expect(h.sent.map((e) => e.to)).toEqual([OWNER, 'a@client.com', 'b@client.com']);
    for (const e of h.sent) {
      expect(typeof e.to).toBe('string'); // never an array: nobody sees the other addresses
      const url = e.headers['List-Unsubscribe'].slice(1, -1);
      expect(url).toBe(`https://api.test/api/public/recap-unsubscribe/${unsubscribeToken(e.to, 'test-secret')}`);
      expect(e.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      expect(e.text).toContain(url);
      expect(e.html).not.toMatch(/a@client\.com|b@client\.com/);
      expect(e.subject).toBe('Meeting recap: Weekly sync');
    }
    expect(h.sent[0].replyTo).toBeUndefined();
    expect(h.sent[1].replyTo).toBe(OWNER);
    expect(h.logs.map((l) => l.recipientHash)).toEqual(h.sent.map((e) => emailHash(e.to)));
    expect(JSON.stringify(h.logs)).not.toContain('@');
    expect(h.runs.get('rec-1')).toBe('sent');
  });

  it('idempotent: a second call for the same recording sends nothing', async () => {
    const h = harness();
    await runAttendeeRecap('rec-1', 'user-1', h.deps);
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'already_ran' });
    expect(h.sent).toHaveLength(3);
  });

  it('idempotent under concurrent calls', async () => {
    const h = harness();
    await Promise.all([runAttendeeRecap('rec-1', 'user-1', h.deps), runAttendeeRecap('rec-1', 'user-1', h.deps)]);
    expect(h.sent).toHaveLength(3);
  });

  it('opt-out: an unsubscribed attendee gets nothing', async () => {
    const h = harness({ optedOut: [emailHash('a@client.com')] });
    await runAttendeeRecap('rec-1', 'user-1', h.deps);
    expect(h.sent.map((e) => e.to)).toEqual([OWNER, 'b@client.com']);
  });

  it('everyone opted out: no_recipients', async () => {
    const h = harness({ optedOut: [emailHash('a@client.com'), emailHash('b@client.com')] });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toMatchObject({ done: true, status: 'no_recipients', sent: 0 });
    expect(h.sent).toHaveLength(0);
  });

  it('over the per-meeting cap: sends to nobody and does not retry', async () => {
    const h = harness({ attendees: people(RECAP_MAX_RECIPIENTS + 1) });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toMatchObject({ done: true, status: 'over_cap', sent: 0 });
    expect(h.sent).toHaveLength(0);
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: false, reason: 'already_ran' });
  });

  it('per-account daily cap', async () => {
    const h = harness({ sentToday: RECAP_MAX_SENDS_PER_USER_PER_DAY - 2 });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toMatchObject({ status: 'daily_cap', sent: 0 });
    expect(h.sent).toHaveLength(0);
  });

  it('calendar read fails or returns no attendees: nothing is sent', async () => {
    const h = harness({ attendees: [] });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toMatchObject({ status: 'no_attendees' });
    const h2 = harness();
    h2.deps.fetchAttendees = async () => { throw new Error('401'); };
    expect(await runAttendeeRecap('rec-1', 'user-1', h2.deps)).toMatchObject({ status: 'calendar_unavailable' });
    expect(h.sent.length + h2.sent.length).toBe(0);
  });

  it('one failed send is logged as failed and the rest still go', async () => {
    const h = harness({ failFor: ['a@client.com'] });
    expect(await runAttendeeRecap('rec-1', 'user-1', h.deps)).toEqual({ done: true, status: 'sent', sent: 2, failed: 1 });
    expect(h.logs.find((l) => l.recipientHash === emailHash('a@client.com'))?.status).toBe('failed');
  });
});

describe('server switch', () => {
  it('is off unless set, on for listed testers only', () => {
    expect(hasAttendeeRecap('u1', {})).toBe(false);
    expect(hasAttendeeRecap('u1', { ATTENDEE_RECAP_ENABLED: 'false' })).toBe(false);
    expect(hasAttendeeRecap('u1', { ATTENDEE_RECAP_ENABLED: 'true' })).toBe(true);
    expect(hasAttendeeRecap('U1', { ATTENDEE_RECAP_TESTER_IDS: 'x, u1' })).toBe(true);
    expect(hasAttendeeRecap('u2', { ATTENDEE_RECAP_TESTER_IDS: 'x, u1' })).toBe(false);
  });
});

describe('template', () => {
  const base = {
    title: 'Weekly <sync>', startedAt: '2026-12-28T13:00:00Z', timezone: 'Asia/Kolkata', durationSeconds: 3900,
    summary: 'Para one.\n\nPara two.', keyPoints: Array.from({ length: 9 }, (_, i) => `kp${i}`), actionItems: Array.from({ length: 12 }, (_, i) => `ai${i}`),
    ownerName: 'Pat', notesUrl: 'https://meetingmind.org/share/T', unsubscribeUrl: 'https://api.test/u/1', webAppUrl: 'https://meetingmind.org/',
  };
  it('escapes, caps lists, shows the time in the meeting zone, and always has the opt-out', () => {
    const { html, text } = renderAttendeeRecapEmail(base);
    expect(html).toContain('Weekly &lt;sync&gt;');
    expect(html).not.toContain('<sync>');
    expect(text).toContain('kp5');
    expect(text).not.toContain('kp6');
    expect(text).toContain('ai9');
    expect(text).not.toContain('ai10');
    expect(text).toMatch(/6:30\s?PM GMT\+5:30/);
    expect(text).toContain('1 h 5 min');
    expect(text).toContain("Don't want meeting recaps from MeetingMind? Unsubscribe: https://api.test/u/1");
    expect(html).toContain('href="https://api.test/u/1"');
    expect(text).toContain('View the full notes: https://meetingmind.org/share/T');
    // CAN-SPAM: the published business postal address is in both parts
    expect(text.trim().split('\n').pop()).toBe(RECAP_POSTAL_ADDRESS);
    expect(html).toContain('5900 Balcones Drive STE 100, Austin, TX 78731');
  });
  it('no notes link when none was made; refuses without an unsubscribe link', () => {
    expect(renderAttendeeRecapEmail({ ...base, notesUrl: null }).text).not.toContain('View the full notes');
    expect(() => renderAttendeeRecapEmail({ ...base, unsubscribeUrl: '' })).toThrow();
  });
  it('subject is one line and capped', () => {
    expect(attendeeRecapSubject('a\nb')).toBe('Meeting recap: a b');
    expect(attendeeRecapSubject('x'.repeat(300)).length).toBe(150);
  });
});

describe('provider attendee parsers', () => {
  it('Google: resource, self, declined, organizer', () => {
    const a = googleAttendees({
      attendees: [{ email: 'r@resource.calendar.google.com', resource: true }, { email: 'me@x.com', self: true }, { email: 'n@x.com', responseStatus: 'declined' }],
      organizer: { email: 'boss@x.com' },
    });
    expect(a).toEqual([
      { email: 'r@resource.calendar.google.com', resource: true, self: false, response: undefined },
      { email: 'me@x.com', resource: false, self: true, response: undefined },
      { email: 'n@x.com', resource: false, self: false, response: 'declined' },
      { email: 'boss@x.com', self: false, response: 'accepted' },
    ]);
  });
  it('Microsoft: type resource, declined, organizer', () => {
    const a = graphAttendees({
      attendees: [{ type: 'resource', emailAddress: { address: 'room@x.com' } }, { type: 'required', emailAddress: { address: 'p@x.com' }, status: { response: 'declined' } }],
      organizer: { emailAddress: { address: 'o@x.com' } },
    });
    expect(a).toEqual([
      { email: 'room@x.com', resource: true, response: undefined },
      { email: 'p@x.com', resource: false, response: 'declined' },
      { email: 'o@x.com', response: 'accepted' },
    ]);
  });
});

describe('routes', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    const { attendeeRecapUserRouter, recapUnsubscribeRouter } = await import('../src/routes/attendeeRecap.js');
    const { errorHandler } = await import('../src/middleware/errorHandler.js');
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    app.use('/api/attendee-recap', attendeeRecapUserRouter);
    app.use('/api/public/recap-unsubscribe', recapUnsubscribeRouter);
    app.use(errorHandler);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => {
    db = new FakeDb();
    db.seed('profiles', { id: 'user-1', email: OWNER, preferences: { voice_assistant: true } });
    delete process.env.ATTENDEE_RECAP_ENABLED;
    delete process.env.ATTENDEE_RECAP_TESTER_IDS;
    process.env.ATTENDEE_RECAP_UNSUBSCRIBE_SECRET = 'route-secret';
  });

  it('switch off: setting is hidden and cannot be turned on', async () => {
    expect(await (await fetch(`${base}/api/attendee-recap`)).json()).toEqual({ available: false, enabled: false });
    const put = await fetch(`${base}/api/attendee-recap`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    expect(put.status).toBe(404);
    expect(db.rows('profiles')[0].preferences).toEqual({ voice_assistant: true });
  });

  it('switch on for a tester: default off, can be turned on, other preferences kept', async () => {
    process.env.ATTENDEE_RECAP_TESTER_IDS = 'user-1';
    expect(await (await fetch(`${base}/api/attendee-recap`)).json()).toEqual({ available: true, enabled: false });
    const put = await fetch(`${base}/api/attendee-recap`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    expect(await put.json()).toEqual({ available: true, enabled: true });
    expect(db.rows('profiles')[0].preferences).toEqual({ voice_assistant: true, attendee_recap: true });
  });

  it('unsubscribe: GET only shows a button (link scanners do not opt out), POST opts out, twice is fine', async () => {
    const token = unsubscribeToken('A@Client.com', 'route-secret');
    const page = await fetch(`${base}/api/public/recap-unsubscribe/${token}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<form method="post">');
    expect(db.rows('attendee_recap_optouts')).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${base}/api/public/recap-unsubscribe/${token}`, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
      expect(r.status).toBe(200);
    }
    expect(db.rows('attendee_recap_optouts').map((r) => r.email_hash)).toEqual([emailHash('a@client.com')]);
  });

  it('unsubscribe: a forged token is refused and stores nothing', async () => {
    const forged = unsubscribeToken('a@client.com', 'wrong-secret');
    expect((await fetch(`${base}/api/public/recap-unsubscribe/${forged}`, { method: 'POST' })).status).toBe(404);
    expect(db.rows('attendee_recap_optouts')).toHaveLength(0);
  });
});
