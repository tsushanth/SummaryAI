// The Gaugemint tag is added by lib/analytics.ts (loaded from components/analytics/GaugemintTag.tsx in the root layout), only once a public
// page is open, and its `data-include` allowlist keeps it from counting anything else (signed-in pages, /share/[token], admin).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the tag loader uses the meetingmind.org domain, an allowlist variant and only loads on public pages', () => {
  const lib = read('../src/lib/analytics.ts');
  assert.match(lib, /ANALYTICS_DOMAIN = 'meetingmind\.org'/);
  assert.match(lib, /https:\/\/guagemint\.com\/js\/script\.exclusions\.js/);
  assert.match(lib, /'data-include'/);
  const tag = read('../src/components/analytics/GaugemintTag.tsx');
  assert.match(tag, /isCountedPath\(pathname\)/);
  assert.ok(read('../src/app/layout.tsx').includes('<GaugemintTag />'));
  assert.ok(!read('../src/app/page.tsx').includes('next/script'), 'the landing page no longer carries its own tag');
});

test('no other source file loads Gaugemint (the admin embed validator only names the host)', () => {
  const root = new URL('../src/', import.meta.url);
  const hits = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
      if (e.isDirectory()) walk(full);
      else if (/\.(tsx?|jsx?|mjs)$/.test(e.name) && /guagemint\.com/i.test(readFileSync(full, 'utf8'))) hits.push(full.pathname);
    }
  };
  walk(root);
  // The admin embed validator (src/lib/gaugemintEmbed.ts) names the host to allow-list it; it loads nothing.
  const loaders = hits.filter((h) => !h.endsWith('/src/lib/gaugemintEmbed.ts'));
  assert.equal(loaders.length, 1, `expected only lib/analytics.ts, got ${hits}`);
  assert.ok(loaders[0].endsWith('/src/lib/analytics.ts'));
  assert.ok(!/js\/script/.test(read('../src/lib/gaugemintEmbed.ts')), 'the validator must not reference the tag script');
});
