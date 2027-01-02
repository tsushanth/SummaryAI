/**
 * When a scheduled bot join should go out now instead of waiting.
 *
 * A meeting whose start is already past, or only a few minutes away, is almost always one the user is in (or about to be in)
 * while adding it. Waiting for start minus offset then means the bot shows up late, or a client's rounded-up default time
 * (the web form used to default to the next quarter hour) holds it back for up to 15 minutes. So: start at most
 * IMMEDIATE_JOIN_WINDOW_MS ahead, or a join time already reached, sends the bot immediately.
 */
export const IMMEDIATE_JOIN_WINDOW_MS = 5 * 60 * 1000;

export function shouldJoinImmediately(
  scheduledStart: Date,
  offsetMinutes: number,
  now: Date = new Date()
): boolean {
  const start = scheduledStart.getTime();
  // An unparseable start cannot be scheduled; sending the bot now is the useful outcome.
  if (Number.isNaN(start)) return true;
  const joinTime = start - (offsetMinutes || 0) * 60 * 1000;
  return joinTime <= now.getTime() || start - now.getTime() <= IMMEDIATE_JOIN_WINDOW_MS;
}
