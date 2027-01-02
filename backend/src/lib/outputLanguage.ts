import { detectLanguageName } from './languageDetect.js';

/**
 * Output language for AI-written text (summaries, Q&A answers, live insights, coaching).
 *
 * Clients send a BCP-47 tag (Android: the user's preference, else the app locale; iOS: the picker). Everything that
 * prompts a model for user-facing text maps it to a language name here and appends one shared instruction, so the
 * behaviour is identical on every surface. No language (null, '', 'auto', or a code we do not know) means "follow the
 * content": the instruction then names the content's language when it can be told, else says "the language of the content".
 */

/** Language subtag (lower case) -> English language name used in prompts. Covers every locale the Android app ships. */
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese',
  it: 'Italian',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Simplified Chinese', // bare 'zh' (old clients) stays Simplified; Traditional variants are resolved in chineseVariantName
  hi: 'Hindi',
  ar: 'Arabic',
  ru: 'Russian',
  nl: 'Dutch',
  pl: 'Polish',
  tr: 'Turkish',
  id: 'Indonesian',
  in: 'Indonesian', // legacy Java/Android code for Indonesian
  ms: 'Malay',
  th: 'Thai',
  tl: 'Tagalog',
  fil: 'Filipino', // Android's newer Filipino locale
  vi: 'Vietnamese',
  cs: 'Czech',
  el: 'Greek',
  fi: 'Finnish',
  hu: 'Hungarian',
  ro: 'Romanian',
  sv: 'Swedish',
  uk: 'Ukrainian',
  // The rest of the transcription languages (lib/transcriptionLanguage.ts): a summary follows the spoken language.
  bg: 'Bulgarian',
  ca: 'Catalan',
  da: 'Danish',
  et: 'Estonian',
  he: 'Hebrew',
  iw: 'Hebrew', // legacy Java/Android code
  hr: 'Croatian',
  lt: 'Lithuanian',
  lv: 'Latvian',
  no: 'Norwegian',
  nb: 'Norwegian',
  nn: 'Norwegian',
  sk: 'Slovak',
  // Android UI languages added in the 2026-12-06 translation waves (#173): an explicit request in one of them is honoured.
  af: 'Afrikaans',
  am: 'Amharic',
  az: 'Azerbaijani',
  be: 'Belarusian',
  bn: 'Bengali',
  bs: 'Bosnian',
  eu: 'Basque',
  fa: 'Persian',
  gl: 'Galician',
  gu: 'Gujarati',
  hy: 'Armenian',
  is: 'Icelandic',
  ka: 'Georgian',
  kk: 'Kazakh',
  km: 'Khmer',
  kn: 'Kannada',
  ky: 'Kyrgyz',
  lo: 'Lao',
  mk: 'Macedonian',
  ml: 'Malayalam',
  mn: 'Mongolian',
  mr: 'Marathi',
  my: 'Burmese',
  ne: 'Nepali',
  pa: 'Punjabi',
  si: 'Sinhala',
  sl: 'Slovenian',
  sq: 'Albanian',
  sr: 'Serbian',
  sw: 'Swahili',
  ta: 'Tamil',
  te: 'Telugu',
  ur: 'Urdu',
  uz: 'Uzbek',
  zu: 'Zulu',
};

/** Chinese written in Traditional characters, by market (wording differs: Taiwan 軟體/網路, Hong Kong 軟件/網絡). */
const TRADITIONAL_CHINESE_NAMES: Record<'tw' | 'hk', string> = {
  tw: 'Traditional Chinese (Taiwan)',
  hk: 'Traditional Chinese (Hong Kong)',
};

/**
 * Name for a Chinese tag, from its script and region subtags: zh-TW / zh-Hant / zh-Hant-TW => Taiwan, zh-HK / zh-MO /
 * zh-Hant-HK / zh-Hant-MO => Hong Kong, everything else (zh, zh-CN, zh-SG, zh-Hans, ...) => Simplified.
 */
function chineseVariantName(subtags: string[]): string {
  const script = subtags.find((t) => t.length === 4);
  const region = subtags.find((t) => t.length === 2);
  const traditional = script === 'hant' || (script === undefined && (region === 'tw' || region === 'hk' || region === 'mo'));
  if (!traditional) return LANGUAGE_NAMES.zh;
  return region === 'hk' || region === 'mo' ? TRADITIONAL_CHINESE_NAMES.hk : TRADITIONAL_CHINESE_NAMES.tw;
}

/**
 * Map a BCP-47 language code (or "es_MX") to a human-readable language name for prompting.
 * Returns null for unrecognized / "auto" / empty values.
 */
export function languageNameForCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const normalized = code.trim().toLowerCase();
  if (!normalized || normalized === 'auto') return null;
  const subtags = normalized.split(/[-_]/);
  const base = subtags[0];
  // Own keys only: a plain object lookup would resolve 'constructor' / '__proto__' to Object.prototype members.
  if (!base || !Object.hasOwn(LANGUAGE_NAMES, base)) return null;
  return base === 'zh' ? chineseVariantName(subtags.slice(1)) : LANGUAGE_NAMES[base];
}

/** The first usable output language: explicit request value, then the recording's stored one. null = leave the model default. */
export function pickOutputLanguage(...candidates: Array<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (languageNameForCode(c)) return c as string;
  }
  return null;
}

/**
 * The language a summary is written in: the one chosen for the recording, else the language transcription detected
 * ("same language as the recording"). A document has no detected language (it is stored as 'en' whatever it says), so
 * null: the summary prompt then asks the model to follow the text.
 */
export function summaryLanguageCode(
  recording: { output_language?: string | null; content_type?: string | null; file_path?: string | null },
  detectedLanguage: string | null | undefined
): string | null {
  const isDocument = recording.content_type === 'application/pdf' || !!recording.file_path?.endsWith('.pdf');
  return pickOutputLanguage(recording.output_language, isDocument ? null : detectedLanguage);
}

/** What the text to follow is: a meeting transcript, a stored summary, or the user's question (chat, Q&A). */
export type LanguageSubject = 'transcript' | 'summary' | 'question';

export interface LanguageInstructionOptions {
  /** A piece of the content, used to NAME its language when no language code was chosen. */
  sample?: string | null;
  /** What the language is taken from. Default: the transcript. */
  subject?: LanguageSubject;
}

const KEEP_MACHINE_PARTS =
  'Keep JSON keys, enum values and ids exactly as specified above, and quote the transcript verbatim in its original language.';

/**
 * Sentence appended to a system prompt so free-text output is written in the right language.
 *
 * - A usable `code` (the user's choice, or the recording's stored language): write in that language.
 * - No code ("Auto", old clients): follow the content. When `opts.sample` is clearly in one language, the prompt NAMES it,
 *   because a generic "same language as the content" line leaves short fields (reasons, titles, one-line points) in English
 *   next to English instructions. When the language is not clear, the generic line is used.
 *
 * Machine-readable parts (JSON keys, enum values such as "now" or "verified", ids) must stay as the prompt specifies.
 */
export function languageInstruction(code: string | null | undefined, opts: LanguageInstructionOptions = {}): string {
  const name = languageNameForCode(code);
  if (name) {
    return `\n\nWrite all user-facing text in ${name}, even if the transcript is in another language. ${KEEP_MACHINE_PARTS}`;
  }
  const subject = opts.subject ?? 'transcript';
  const detected = detectLanguageName(opts.sample);
  if (subject === 'question') {
    const named = detected ? `The user's question is in ${detected}. ` : '';
    return `\n\n${named}Write the answer in the language of the user's question, even though these instructions are in English and the sources may be in another language. ${KEEP_MACHINE_PARTS}`;
  }
  if (detected) {
    return `\n\nThe ${subject} is in ${detected}. Write all user-facing text in ${detected}, including short fields such as reasons, titles and one-line items, even though these instructions are in English. ${KEEP_MACHINE_PARTS}`;
  }
  return `\n\nWrite all user-facing text, including short fields such as reasons, titles and one-line items, in the main language of the ${subject}, even though these instructions are in English. ${KEEP_MACHINE_PARTS}`;
}
