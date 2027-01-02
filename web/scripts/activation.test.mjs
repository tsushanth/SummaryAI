// Tests for the activation-funnel helpers. Run: node --test scripts/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ACTIVATION_EVENT_NAMES, newAnonId, getOrCreateAnonId, isValidAnonId, parseUtm, rememberAttribution, attributionProps, buildEvent,
  trackingAllowed, shouldEmitOnce, observeRecordingsList, isFirstRecording, markFirstRecordingDone, isFreshSignup, summaryViewedState,
  ATTRIBUTION_KEY, testBrowserReason,
} from '../src/lib/activation.ts';

const fakeStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), m }; };

// The backend also accepts Android-only names (feature use and failure counts, migrations 054/055) the website never sends.
test('every web event name is accepted by the backend contract', () => {
  const backend = fs.readFileSync(new URL('../../backend/src/services/activationEvents.ts', import.meta.url), 'utf8');
  const names = [...backend.match(/ACTIVATION_EVENT_NAMES = \[([\s\S]*?)\] as const/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  for (const n of ACTIVATION_EVENT_NAMES) assert.ok(names.includes(n), n);
  assert.deepEqual([...ACTIVATION_EVENT_NAMES], names.slice(0, ACTIVATION_EVENT_NAMES.length));
});

test('anon ids are valid, stable per storage, and regenerated if storage holds junk', () => {
  const id = newAnonId();
  assert.equal(isValidAnonId(id), true);
  const s = fakeStore();
  const a = getOrCreateAnonId(s);
  assert.equal(getOrCreateAnonId(s), a);
  s.setItem('mm_act_anon', 'junk');
  assert.notEqual(getOrCreateAnonId(s), 'junk');
  assert.equal(isValidAnonId(getOrCreateAnonId(null)), true);
  assert.throws(() => newAnonId(() => 'x'));
});

test('parseUtm keeps short [a-z0-9._-] tags, drops injection, ignores own-host and bad referrers', () => {
  const a = parseUtm('?utm_source=Reddit&utm_medium=cpc&utm_campaign=Nov-1', 'https://News.Example.com/post?x=1', 'meetingmind.org', '/');
  assert.deepEqual(a, { utm_source: 'reddit', utm_medium: 'cpc', utm_campaign: 'nov-1', referrer_host: 'news.example.com', landing_path: '/' });
  assert.deepEqual(parseUtm('?utm_source=a%20b%3Bdrop&utm_medium=' + 'x'.repeat(200), 'https://meetingmind.org/auth', 'meetingmind.org', '/auth?x=1'), { utm_medium: 'x'.repeat(64) });
  assert.deepEqual(parseUtm('', '', 'meetingmind.org', ''), {});
  assert.deepEqual(parseUtm('', 'not a url', 'h', ''), {});
});

test('first touch wins and is stored in the session store', () => {
  const s = fakeStore();
  const first = rememberAttribution(s, { utm_source: 'reddit' });
  const later = rememberAttribution(s, { utm_source: 'google' });
  assert.deepEqual(first, { utm_source: 'reddit' });
  assert.deepEqual(later, { utm_source: 'reddit' });
  const empty = fakeStore();
  rememberAttribution(empty, {});
  assert.equal(empty.getItem(ATTRIBUTION_KEY), null);
});

test('attribution props are short enums only', () => {
  assert.deepEqual(attributionProps({ utm_source: 'reddit', referrer_host: 'a.b.com', landing_path: '/x', utm_campaign: 'y'.repeat(41) }), { utm_source: 'reddit', referrer_host: 'a.b.com' });
});

test('buildEvent enforces the allow-list and strips free text, objects and extra keys', () => {
  const id = newAnonId();
  assert.throws(() => buildEvent('purchase', id));
  assert.throws(() => buildEvent('landed', 'short'));
  const e = buildEvent('summary_viewed', id, { state: 'ok', n: 1.23456, flag: true, note: 'free text here', obj: { a: 1 }, 'Bad Key': 1 }, '1.0');
  assert.deepEqual(e, { anon_id: id, name: 'summary_viewed', props: { state: 'ok', n: 1.23, flag: true }, platform: 'web', app_version: '1.0' });
  const many = buildEvent('landed', id, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i])));
  assert.equal(Object.keys(many.props).length, 8);
});

test('emission is off by default and honours Do Not Track and Global Privacy Control', () => {
  assert.equal(trackingAllowed({}), false);
  assert.equal(trackingAllowed({ flag: '0' }), false);
  assert.equal(trackingAllowed({ flag: '1' }), true);
  assert.equal(trackingAllowed({ flag: '1', doNotTrack: '1' }), false);
  assert.equal(trackingAllowed({ flag: '1', doNotTrack: 'yes' }), false);
  assert.equal(trackingAllowed({ flag: '1', gpc: true }), false);
  assert.equal(trackingAllowed({ flag: '1', doNotTrack: '0', gpc: false }), true);
});

test('shouldEmitOnce is true once per key', () => {
  const s = fakeStore();
  assert.equal(shouldEmitOnce(s, 'k'), true);
  assert.equal(shouldEmitOnce(s, 'k'), false);
  assert.equal(shouldEmitOnce(null, 'k'), true);
});

test('first-recording tracking: empty list marks it, a non-empty list or a finished recording clears it, filters are ignored', () => {
  const s = fakeStore();
  assert.equal(isFirstRecording(s), false);
  observeRecordingsList(s, 0, true);
  assert.equal(isFirstRecording(s), false);
  observeRecordingsList(s, 0, false);
  assert.equal(isFirstRecording(s), true);
  markFirstRecordingDone(s);
  observeRecordingsList(s, 0, false); // stays cleared: an account that already recorded once is not "first" again
  assert.equal(isFirstRecording(s), false);
  const t = fakeStore();
  observeRecordingsList(t, 0, false);
  observeRecordingsList(t, 3, false);
  assert.equal(isFirstRecording(t), false);
  assert.equal(isFirstRecording(null), false);
});

test('a signup counts as fresh for 15 minutes', () => {
  const now = Date.parse('2026-11-03T12:00:00Z');
  assert.equal(isFreshSignup('2026-11-03T11:50:00Z', now), true);
  assert.equal(isFreshSignup('2026-11-03T11:30:00Z', now), false);
  assert.equal(isFreshSignup(undefined, now), false);
  assert.equal(isFreshSignup('garbage', now), false);
});

test('summary_viewed state maps the summary tab kinds', () => {
  assert.equal(summaryViewedState('summary'), 'ok');
  assert.equal(summaryViewedState('too_short'), 'too_short');
  assert.equal(summaryViewedState('no_speech'), 'no_speech');
  assert.equal(summaryViewedState('processing'), null);
  assert.equal(summaryViewedState('failed_upload'), null);
});

test('the step counts are on in the production build and reach next build', () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('../fly.toml'), /NEXT_PUBLIC_ACTIVATION_EVENTS = "1"/);
  const docker = read('../Dockerfile');
  assert.match(docker, /^ARG NEXT_PUBLIC_ACTIVATION_EVENTS$/m);
  const env = docker.indexOf('ENV NEXT_PUBLIC_ACTIVATION_EVENTS=$NEXT_PUBLIC_ACTIVATION_EVENTS');
  assert.ok(env > 0 && env < docker.indexOf('RUN npm run build'));
});

test('a recording counts as started only after the microphone opened', () => {
  const page = fs.readFileSync(new URL('../src/app/(dashboard)/recordings/new/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /await recorder\.startRecording\(\)[\s\S]{0,80}first_recording_started/);
});

test('our own browsers are marked: automation, or ?mm_test=1 until ?mm_test=0', () => {
  const s = fakeStore();
  assert.equal(testBrowserReason(s, '', false), null);
  assert.equal(testBrowserReason(s, '', undefined), null);
  assert.equal(testBrowserReason(s, '', true), 'automation');
  assert.equal(testBrowserReason(s, '?mm_test=1', false), 'marker');
  assert.equal(testBrowserReason(s, '?utm_source=x', false), 'marker'); // remembered
  assert.equal(testBrowserReason(s, '?mm_test=0', false), null);
  assert.equal(testBrowserReason(s, '', false), null);
  assert.equal(testBrowserReason(s, '?mm_test=yes', false), null);
  assert.equal(testBrowserReason(null, '', false), null);
  assert.equal(testBrowserReason(null, '?mm_test=1', false), 'marker');
});

test('the test mark survives the property limit and the emitter puts it first', () => {
  const props = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k${i}`, i]));
  const ev = buildEvent('record_clicked', 'a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab', { test: true, test_reason: 'automation', ...props });
  assert.equal(ev.props.test, true);
  assert.equal(ev.props.test_reason, 'automation');
  const client = fs.readFileSync(new URL('../src/lib/activationClient.ts', import.meta.url), 'utf8');
  assert.match(client, /\{ test: true, test_reason: why, \.\.\.props \}/);
});
