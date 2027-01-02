// Guards the recording page layout. Run: node --test scripts/*.test.mjs
// Bug (2026-12-29): on phones the root was `h-full`, so the tall header used all the
// height and the summary/transcript box (flex-1 overflow-auto) was squeezed to 0 px.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/app/(dashboard)/recordings/[id]/page.tsx', import.meta.url), 'utf8');

test('recording page root grows on phones and is fixed-height only from md up', () => {
  assert.match(src, /<div className="flex min-h-full flex-col md:h-full">/);
  assert.doesNotMatch(src, /<div className="flex h-full flex-col">/);
});
