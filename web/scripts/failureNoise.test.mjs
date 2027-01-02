// Which web errors the failure reporter drops. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isIgnorableWebFailure } from '../src/lib/failureNoise.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

test('the Deno-runtime getReader rejection (2026-11-10, path /, 0 users) is dropped', () => {
  const text = "Cannot read properties of undefined (reading 'getReader')\nTypeError: Cannot read properties of undefined (reading 'getReader')\n    at N (<script>:2:17669)\n    at ext:core/01_core.js:294:9\n    at eventLoopTick (ext:core/01_core.js:178:7)";
  assert.equal(isIgnorableWebFailure(text), true);
  assert.equal(isIgnorableWebFailure('x\n    at node:internal/process/task_queues:95:5'), true);
});

test('crawler user agents are dropped, real browsers are not', () => {
  assert.equal(isIgnorableWebFailure('boom', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/120.0 Safari/537.36'), true);
  assert.equal(isIgnorableWebFailure('boom', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15'), false);
  assert.equal(isIgnorableWebFailure('boom'), false);
});

test('the old browser-noise list still applies and a genuine code error is still reported', () => {
  for (const t of ['Script error.', 'ResizeObserver loop limit exceeded', 'TypeError: Failed to fetch', 'Load failed', 'AbortError: x', 'at chrome-extension://abc/x.js:1:1']) {
    assert.equal(isIgnorableWebFailure(t), true, t);
  }
  assert.equal(isIgnorableWebFailure("TypeError: Cannot read properties of undefined (reading 'map')\n    at Page (https://meetingmind.org/_next/static/chunks/app/page.js:1:1)"), false);
});

test('a bare "Script error." is dropped even when the stack of the reporter follows it', () => {
  const text = 'Script error.\nError: Script error.\n    at onError (https://meetingmind.org/_next/static/chunks/app/layout.js:1:1)';
  assert.equal(isIgnorableWebFailure(text), true);
  // an anchored pattern must not start matching inside a real error's stack
  assert.equal(isIgnorableWebFailure("TypeError: x is not a function\n    at Script error. (https://meetingmind.org/a.js:1:1)"), false);
});

test('WebFailureReporter uses the shared filter', () => {
  const src = readFileSync(path.join(here, '../src/components/WebFailureReporter.tsx'), 'utf8');
  assert.ok(src.includes('isIgnorableWebFailure('));
  assert.ok(!src.includes('const IGNORE'));
});

// h-184aebe5e1 (2026-12-08..31, 6 reports on "/" and "/privacy"): React error #446 ("resourceRoot was expected to exist") with
// every frame in `eval_script:1:<col>`. The columns are exactly the live react-dom chunk, so a non-browser runtime fetched the
// chunk and eval'd it (a browser reports a <script src> chunk by its URL) under a document without getRootNode. These are kept
// and sent, but tagged robot_suspect so the reporter stores them outside events_real.
test('the eval_script React #446 reports are tagged as a non-browser runtime, still sent', async () => {
  const { robotRuntimeReason } = await import('../src/lib/failureNoise.ts');
  const text = 'Minified React error #446; visit https://react.dev/errors/446 for the full message\n    at <anonymous> (eval_script:1:118757)\n    at iZ (eval_script:1:120121)\n    at ia (eval_script:1:95179)';
  assert.equal(robotRuntimeReason(text, true), 'eval_script');
  assert.equal(isIgnorableWebFailure(text), false, 'not dropped: it is still reported');
  assert.equal(robotRuntimeReason('TypeError: x\n    at P (https://meetingmind.org/_next/static/chunks/app/page.js:1:1)', false), 'no_getRootNode');
  assert.equal(robotRuntimeReason('TypeError: x\n    at P (https://meetingmind.org/_next/static/chunks/app/page.js:1:1)', true), null);
  // a real browser's own eval frames still name the page script, so they stay real reports
  assert.equal(robotRuntimeReason('Error: y\n    at eval (eval at f (https://meetingmind.org/a.js:1:1), <anonymous>:1:1)', true), null);
});

test('WebFailureReporter sends robot_suspect with the reason for a non-browser runtime', () => {
  const src = readFileSync(path.join(here, '../src/components/WebFailureReporter.tsx'), 'utf8');
  assert.ok(src.includes('robotRuntimeReason('));
  assert.ok(src.includes('robot_suspect'));
});
