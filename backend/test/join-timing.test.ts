// Scheduled joins: a start already past or at most 5 minutes away sends the bot now (owner 12-26: in-meeting add waited for 9:15).
import { describe, it, expect } from 'vitest';
import { shouldJoinImmediately, IMMEDIATE_JOIN_WINDOW_MS } from '../src/lib/joinTiming.js';

const now = new Date('2026-12-27T05:03:13Z');
const at = (min: number) => new Date(now.getTime() + min * 60_000);

describe('shouldJoinImmediately', () => {
  it('past starts join now (meeting already running)', () => {
    expect(shouldJoinImmediately(at(-3), 1, now)).toBe(true);
    expect(shouldJoinImmediately(at(-120), 0, now)).toBe(true);
  });
  it('a start right now joins now', () => {
    expect(shouldJoinImmediately(now, 1, now)).toBe(true);
    expect(shouldJoinImmediately(now, 0, now)).toBe(true);
  });
  it('starts up to 5 minutes ahead join now', () => {
    expect(shouldJoinImmediately(at(2), 1, now)).toBe(true);
    expect(shouldJoinImmediately(at(5), 0, now)).toBe(true);
    expect(IMMEDIATE_JOIN_WINDOW_MS).toBe(5 * 60_000);
  });
  it('later starts stay scheduled (the 9:15 case at 9:03 is a real future meeting)', () => {
    expect(shouldJoinImmediately(at(5.1), 0, now)).toBe(false);
    expect(shouldJoinImmediately(at(12), 1, now)).toBe(false);
    expect(shouldJoinImmediately(at(24 * 60), 1, now)).toBe(false);
  });
  it('a join offset that already passed joins now even beyond the window', () => {
    expect(shouldJoinImmediately(at(8), 10, now)).toBe(true);
  });
  it('an unparseable start joins now instead of never', () => {
    expect(shouldJoinImmediately(new Date('nope'), 1, now)).toBe(true);
  });
});
