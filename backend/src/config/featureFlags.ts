/**
 * Server-side feature flags. Each is OFF unless its environment variable says otherwise, so an unset or misspelled
 * variable keeps the feature hidden. Read at request time, so a restart and tests both see changes.
 *
 *   FEATURE_PHONE_CALLS      Phone calls for everyone. To switch on: set it to 1, true, on or yes.
 *   PHONE_CALLS_TESTER_IDS   Comma separated account ids that have phone calls while the switch above is off.
 *
 *   BOT_PLAN_ENABLED, BOT_PLAN_TESTER_IDS, NEXT_MEETING_PROMPT_ENABLED, NEXT_MEETING_PROMPT_TESTER_IDS   see below.
 *
 * Phone calls also need the calls subaccount settings (phone/settings.ts); without them nobody has the feature.
 * These say which accounts have it; who is shown it also depends on the country (phone/availability.ts).
 */
const ON = new Set(['1', 'true', 'on', 'yes']);

export function isPhoneCallsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return ON.has(String(env.FEATURE_PHONE_CALLS ?? '').trim().toLowerCase());
}

export function isPhoneTester(userId: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (!userId) return false;
  const id = userId.toLowerCase();
  return String(env.PHONE_CALLS_TESTER_IDS ?? '').split(',').some((x) => x.trim().toLowerCase() === id);
}

/** Whether this account may use phone calls at all. */
export function hasPhoneCalls(userId: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return isPhoneCallsEnabled(env) || isPhoneTester(userId, env);
}

/** On for everyone (`flag` is an explicit yes) or for the account ids listed in `testers`. */
function onFor(userId: string, flag: string | undefined, testers: string | undefined): boolean {
  if (ON.has(String(flag ?? '').trim().toLowerCase())) return true;
  const id = userId.toLowerCase();
  return String(testers ?? '').split(',').some((x) => x.trim().toLowerCase() === id);
}

/**
 * The paid bot plan (services/botPlan.ts): BOT_PLAN_ENABLED for everyone, BOT_PLAN_TESTER_IDS for listed accounts.
 * Off: nothing is offered. A purchase that was already verified keeps its minutes either way.
 */
export const hasBotPlanOffer = (userId: string, env: Record<string, string | undefined> = process.env): boolean =>
  onFor(userId, env.BOT_PLAN_ENABLED, env.BOT_PLAN_TESTER_IDS);

/** The offer to record the next meeting after a summary: NEXT_MEETING_PROMPT_ENABLED, NEXT_MEETING_PROMPT_TESTER_IDS. */
export const hasNextMeetingPrompt = (userId: string, env: Record<string, string | undefined> = process.env): boolean =>
  onFor(userId, env.NEXT_MEETING_PROMPT_ENABLED, env.NEXT_MEETING_PROMPT_TESTER_IDS);

/**
 * Attendee recap emails (services/attendeeRecap.ts): ATTENDEE_RECAP_ENABLED for everyone, ATTENDEE_RECAP_TESTER_IDS for
 * listed accounts. PENDING OWNER APPROVAL (2026-12-28): leave both unset. Off: nothing is sent and the setting is hidden.
 * Even when on, each account must also turn the setting on itself (profiles.preferences.attendee_recap, default off).
 */
export const hasAttendeeRecap = (userId: string, env: Record<string, string | undefined> = process.env): boolean =>
  onFor(userId, env.ATTENDEE_RECAP_ENABLED, env.ATTENDEE_RECAP_TESTER_IDS);
