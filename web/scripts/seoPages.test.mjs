// Guards the use-case pages: search-friendly lengths, plain ASCII copy, and the same claim rules as the landing page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { USE_CASES } from '../src/lib/useCases.ts';

test('every use case has a unique slug, a title <= 60 and a description <= 155 characters', () => {
  const slugs = new Set();
  for (const u of USE_CASES) {
    assert.ok(!slugs.has(u.slug), `duplicate slug ${u.slug}`);
    slugs.add(u.slug);
    assert.ok(u.title.length <= 60, `${u.slug} title is ${u.title.length} chars`);
    assert.ok(u.description.length <= 155, `${u.slug} description is ${u.description.length} chars`);
    assert.ok(u.faq.length >= 3, `${u.slug} needs a visible FAQ`);
    assert.match(u.photo.src, /^https:\/\/images\.unsplash\.com\/photo-/);
    assert.ok(u.photo.alt.length > 10, `${u.slug} photo needs alt text`);
  }
});

test('use-case copy is ASCII only and makes no unbacked claims', () => {
  const text = JSON.stringify(USE_CASES);
  assert.ok(/^[\x00-\x7F]*$/.test(text), 'non-ASCII character in use-case copy');
  for (const re of [/\b(ios|iphone|ipad|mac(os)?|windows)\b/i, /\bunlimited\b/i, /no bot|invisible|silent/i, /\b\d[\d,]* (users|customers|teams)\b/i, /rated|award|testimonial/i, /phone[ -]?call|call recording/i]) {
    assert.ok(!re.test(text), `use-case copy matches ${re}`);
  }
});

test('the sitemap lists every use case', () => {
  const sitemap = readFileSync(new URL('../src/app/sitemap.ts', import.meta.url), 'utf8');
  assert.match(sitemap, /USE_CASES\.map/);
});

test('robots.txt points at the sitemap and keeps the share links and API out', () => {
  const robots = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8');
  assert.match(robots, /^Sitemap: https:\/\/meetingmind\.org\/sitemap\.xml$/m);
  for (const bot of ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) assert.match(robots, new RegExp(`User-agent: ${bot}\\nAllow: /\\nDisallow: /share/`));
});
