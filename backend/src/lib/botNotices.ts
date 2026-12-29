/**
 * What the meeting bot says in the meeting chat (owner, 2026-12-28: the bot never leaves without telling the meeting).
 * Every line here is a PROPOSAL waiting for the owner's wording OK: nothing is posted unless BOT_CHAT_NOTICES=on.
 * Plain ASCII, no em dashes, far under the 4,000-character chat limits. The stop command is the in-chat shortcut
 * (like Fireflies' "/ff leave"): anyone in the meeting can type it.
 */
export const STOP_COMMANDS = ['/mm stop', '/mm leave'];

export const NOTICE = {
  join: 'MeetingMind is recording this meeting to take notes for the person who invited it. To remove it, type /mm stop in this chat.',
  stopAck: 'MeetingMind is leaving now, as asked. Notes up to this point are saved for the person who invited it.',
  ceiling: 'MeetingMind will leave in 5 minutes: it records at most 4 hours of one meeting. Notes up to then are saved.',
  silence: 'No one has spoken for a while, so MeetingMind will leave in 5 minutes. Say anything to keep it here.',
  notetakersOnly: 'Only other notetakers seem to be left, so MeetingMind will leave in 5 minutes. Say anything to keep it here.',
} as const;
export type NoticeKind = keyof typeof NOTICE;

export function chatNoticesOn(env: Record<string, string | undefined> = process.env): boolean {
  return ['1', 'true', 'on', 'yes'].includes((env.BOT_CHAT_NOTICES ?? '').trim().toLowerCase());
}

export const isStopCommand = (text: unknown): boolean =>
  typeof text === 'string' && STOP_COMMANDS.includes(text.replace(/<[^>]*>/g, '').trim().toLowerCase().replace(/\s+/g, ' '));

/** Recall's default notetaker name matches, also used by our own notetakers-only check. */
export const NOTETAKER_NAME_MATCHES = ['notetaker', 'recorder', 'assistant'];
export const looksLikeNotetaker = (name: string | null | undefined): boolean =>
  !!name && NOTETAKER_NAME_MATCHES.some((m) => name.toLowerCase().includes(m));
