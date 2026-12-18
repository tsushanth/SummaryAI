import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COUNTED_PATHS, surfaceOf, isCountedPath, isAppPath, gaugemintAttributes, loadGaugemintTag, blockedReason, posthogKey, isInternalFlags,
  applyOptOutParam, withoutOptOutParam, OPT_OUT_KEY,
} from '../src/lib/analytics.ts';
import { scrubUrlSecrets, scrubProps } from '../src/lib/analyticsScrub.ts';
import { initPostHog, identifyUser, resetUser, posthogConfig, scrubEvent, _resetForTests } from '../src/lib/posthogClient.ts';
import { captureFirstSource, readFirstSource, parseFirstSource, FIRST_SOURCE_KEY } from '../src/lib/firstSource.ts';

function fakePostHog() {
  const calls = [];
  const ph = {
    init: (...a) => void calls.push(['init', a]),
    register: (...a) => void calls.push(['register', a]),
    identify: (...a) => void calls.push(['identify', a]),
    capture: (...a) => void calls.push(['capture', a]),
    reset: (...a) => void calls.push(['reset', a]),
  };
  return { ph, calls };
}
function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), m };
}

test('every public page is counted', () => {
  for (const p of ['/', '/auth', '/privacy', '/terms', '/delete-account']) {
    assert.equal(isCountedPath(p), true, p);
    assert.ok(COUNTED_PATHS.includes(p), p);
  }
});

test('signed-in, admin and private-token routes are not counted', () => {
  const no = [
    '/recordings', '/recordings/abc', '/recordings/new', '/meetings', '/meetings/abc', '/chat', '/search', '/todos', '/phone', '/phone/settings',
    '/settings', '/settings/integrations', '/subscription', '/admin', '/admin/anything', '/share/AbC123token', '/share/x',
    '/auth/callback', '/auth/callback?code=abc', '/auth/reset', '/api/admin/overview', '/not-a-page',
  ];
  for (const p of no) assert.equal(isCountedPath(p), false, p);
  // /auth (public sign-in page) must not be confused with /auth/callback and /auth/reset
  assert.equal(surfaceOf('/auth'), 'public');
  assert.equal(surfaceOf('/auth/callback'), 'token');
  assert.equal(surfaceOf('/auth/reset'), 'token');
  assert.equal(surfaceOf('/recordings'), 'app');
  assert.equal(surfaceOf('/share/tok'), 'token');
  assert.equal(surfaceOf('/admin'), 'admin');
});

test('the tag carries the allowlist and the domain, and no token route is in it', () => {
  const a = gaugemintAttributes();
  assert.equal(a['data-domain'], 'meetingmind.org');
  const list = a['data-include'].split(',');
  assert.deepEqual(list, [...COUNTED_PATHS]);
  for (const p of list) assert.equal(surfaceOf(p), 'public', p);
  assert.ok(!list.some((p) => /share|callback|reset|admin|recordings|settings|subscription|meetings|chat|search|todos|phone/.test(p)));
});

test('loadGaugemintTag adds one tag with data-include, and nothing for blocked browsers', () => {
  function doc() {
    const added = [];
    return {
      added,
      d: {
        getElementById: (id) => (added.length && id === 'gaugemint' ? {} : null),
        createElement: () => { const attrs = {}; return { setAttribute: (k, v) => void (attrs[k] = v), set id(v) { attrs.id = v; }, get id() { return attrs.id; }, set src(v) { attrs.src = v; }, get src() { return attrs.src; }, defer: false, attrs }; },
        body: { appendChild: (n) => void added.push(n.attrs) },
      },
    };
  }
  const ok = doc();
  assert.equal(loadGaugemintTag(ok.d, { hostname: 'meetingmind.org' }), true);
  assert.equal(ok.added[0]['data-include'], COUNTED_PATHS.join(','));
  assert.match(ok.added[0].src, /^https:\/\/guagemint\.com\/js\//);
  assert.equal(loadGaugemintTag(ok.d, { hostname: 'meetingmind.org' }), false, 'once');
  for (const env of [
    { hostname: 'localhost' }, { hostname: 'meetingmind.org', nav: { doNotTrack: '1' } }, { hostname: 'meetingmind.org', nav: { globalPrivacyControl: true } },
    { hostname: 'meetingmind.org', nav: { webdriver: true } }, { hostname: 'meetingmind.org', store: fakeStorage({ [OPT_OUT_KEY]: 'true' }) },
  ]) {
    const d = doc();
    assert.equal(loadGaugemintTag(d.d, env), false, JSON.stringify(Object.keys(env)));
    assert.equal(d.added.length, 0);
  }
  assert.equal(blockedReason({ hostname: 'meetingmind.org' }), null);
});

test('opt-out parameter sets and clears the flag and is removed from the address', () => {
  const s = fakeStorage();
  assert.equal(applyOptOutParam('?meetingmind_ignore=1', s), 'set');
  assert.equal(s.getItem(OPT_OUT_KEY), 'true');
  assert.equal(applyOptOutParam('?meetingmind_ignore=0', s), 'cleared');
  assert.equal(s.getItem(OPT_OUT_KEY), null);
  assert.equal(applyOptOutParam('?x=1', s), null);
  assert.equal(withoutOptOutParam('/auth', '?meetingmind_ignore=1&next=%2Frecordings', '#a'), '/auth?next=%2Frecordings#a');
});

test('PostHog does not init without the key', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(posthogKey({}), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: '' }), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: '   ' }), undefined);
  assert.equal(initPostHog(undefined, ph, false, true), false);
  assert.equal(initPostHog(posthogKey({}), ph, false, true), false);
  assert.equal(calls.length, 0, 'nothing is called on the client when there is no key');
});

test('only a public project key (phc_) turns PostHog on', () => {
  for (const bad of ['k', 'phx_personalKey0123456789abcdef', 'phc_short']) assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: bad }), undefined);
  assert.equal(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: ' phc_testProjectKey0123456789abcdef ' }), 'phc_testProjectKey0123456789abcdef');
});

test('the page title is dropped and emails are replaced anywhere in an event, exception stacks included', () => {
  const cp = scrubEvent({ properties: { title: 'Board call with Acme', $exception_list: [{ value: 'No user maria@example.com', stacktrace: { frames: [{ filename: 'https://meetingmind.org/share/abc?email=a@b.co' }] } }] } });
  assert.equal('title' in cp.properties, false);
  assert.equal(cp.properties.$exception_list[0].value, 'No user <email>');
  assert.equal(cp.properties.$exception_list[0].stacktrace.frames[0].filename, 'https://meetingmind.org/share/<private>?email=<private>');
});

test('PostHog does not init outside a browser, and PostHog only runs on app routes', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(initPostHog('phc_test', ph, false, false), false);
  assert.equal(calls.length, 0);
  assert.equal(isAppPath('/recordings'), true);
  for (const p of ['/', '/auth', '/privacy', '/share/tok', '/auth/callback', '/auth/reset', '/admin']) assert.equal(isAppPath(p), false, p);
});

test('PostHog init follows the standard', () => {
  _resetForTests();
  const { ph, calls } = fakePostHog();
  assert.equal(initPostHog('phc_test', ph, true, true), true);
  assert.equal(initPostHog('phc_test', ph, true, true), true);
  assert.equal(calls.filter((c) => c[0] === 'init').length, 1, 'init once');
  const cfg = calls[0][1][1];
  assert.equal(cfg.person_profiles, 'identified_only');
  assert.equal(cfg.autocapture, false);
  assert.equal(cfg.capture_pageview, false);
  assert.equal(cfg.capture_exceptions, true);
  assert.equal(cfg.disable_session_recording, true);
  assert.equal(typeof cfg.before_send, 'function');
  assert.deepEqual(calls[1], ['register', [{ app: 'meetingmind', surface: 'app', internal: true }]]);
  assert.deepEqual(posthogConfig().capture_pageview, false);
});

test('identify uses the account id and sends first_source once; sign-out resets and keeps the super properties', () => {
  const { ph, calls } = fakePostHog();
  identifyUser(ph, 'user-123', { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/' });
  assert.deepEqual(calls[0], ['identify', ['user-123', undefined, { first_source: { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/' } }]]);
  identifyUser(ph, 'user-123', undefined);
  assert.deepEqual(calls[1], ['identify', ['user-123', undefined, undefined]]);
  resetUser(ph, false);
  assert.deepEqual(calls.slice(2).map((c) => c[0]), ['reset', 'register']);
});

test('the scrubber removes share tokens and auth codes from every string', () => {
  assert.equal(scrubUrlSecrets('https://meetingmind.org/share/AbC123xyz'), 'https://meetingmind.org/share/<private>');
  assert.equal(scrubUrlSecrets('https://meetingmind.org/auth/callback?code=abc123&next=%2Frecordings'), 'https://meetingmind.org/auth/callback?code=<private>&next=%2Frecordings');
  assert.equal(scrubUrlSecrets('https://meetingmind.org/auth/reset#access_token=abc.def&type=recovery'), 'https://meetingmind.org/auth/reset#access_token=<private>&type=recovery');
  assert.equal(scrubUrlSecrets('https://meetingmind.org/recordings/12?tab=summary'), 'https://meetingmind.org/recordings/12?tab=summary');
  const ev = scrubEvent({
    properties: { $current_url: 'https://meetingmind.org/share/SECRET', $referrer: 'https://meetingmind.org/auth/callback?code=SECRET', nested: { u: '/share/SECRET' } },
    $set_once: { $initial_current_url: 'https://meetingmind.org/share/SECRET' },
  });
  assert.ok(!JSON.stringify(ev).includes('SECRET'));
  assert.equal(scrubEvent(null), null);
  assert.equal(scrubProps(undefined), undefined);
});

test('internal browsers: opt-out flag, activation test marker or automation', () => {
  assert.equal(isInternalFlags(fakeStorage(), false), false);
  assert.equal(isInternalFlags(fakeStorage({ [OPT_OUT_KEY]: 'true' }), false), true);
  assert.equal(isInternalFlags(fakeStorage({ mm_act_test: '1' }), false), true);
  assert.equal(isInternalFlags(null, true), true);
});

test('first source keeps utm_source, referrer host and landing path only, first touch wins', () => {
  const f = parseFirstSource('?utm_source=Newsletter&utm_medium=email&email=a@b.c', '/privacy', 'https://news.example/path?q=secret', 'meetingmind.org');
  assert.deepEqual(f, { utm_source: 'newsletter', referrer_host: 'news.example', landing_path: '/privacy' });
  assert.deepEqual(parseFirstSource('', '/', 'https://meetingmind.org/login', 'meetingmind.org'), { utm_source: null, referrer_host: null, landing_path: '/' });
  assert.equal(parseFirstSource('?utm_source=<script>', '/', '', 'meetingmind.org').utm_source, null);
  assert.equal(parseFirstSource('', '/share/SECRET', '', 'meetingmind.org').landing_path, '/share/<private>');
  const s = fakeStorage();
  assert.equal(captureFirstSource('?utm_source=a', '/', '', 'meetingmind.org', s), true);
  assert.equal(captureFirstSource('?utm_source=b', '/x', '', 'meetingmind.org', s), false);
  assert.equal(readFirstSource(s)?.utm_source, 'a');
  assert.ok(s.getItem(FIRST_SOURCE_KEY));
  assert.equal(readFirstSource(fakeStorage()), undefined);
  assert.equal(readFirstSource(fakeStorage({ [FIRST_SOURCE_KEY]: '{bad' })), undefined);
});
