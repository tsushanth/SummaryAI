// Coaching replies are read with the shared tolerant array reader when the whole object does not parse.
import { describe, it, expect, vi } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: {} }));

const { parseCoachingReply } = await import('../src/services/coachingService.js');
const tip = { type: 'tip', text: 'Ask about budget', urgency: 'low' };

describe('parseCoachingReply', () => {
  it('reads a clean reply', () => {
    expect(parseCoachingReply(JSON.stringify({ insights: [tip] }))).toEqual({ insights: [tip] });
  });
  it('keeps the complete insights of a reply cut off at max_tokens', () => {
    const cut = `{"insights":[${JSON.stringify(tip)},{"type":"tip","text":"Summarise the next st`;
    expect(parseCoachingReply(cut)).toEqual({ insights: [tip] });
  });
  it('reads a reply followed by a sentence with a brace', () => {
    const text = `${JSON.stringify({ insights: [tip] })}\nNote: {done}`;
    expect(parseCoachingReply(text)).toEqual({ insights: [tip] });
  });
  it('returns null when there is no insights array', () => {
    expect(parseCoachingReply('Sorry, nothing to add.')).toBeNull();
  });
});
