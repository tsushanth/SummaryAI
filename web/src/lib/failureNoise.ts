/**
 * Web errors that are not product failures (no imports, so node loads this directly: scripts/failureNoise.test.mjs).
 *
 * 2026-11: three `unhandledrejection` reports on path "/" with 0 distinct users, "Cannot read properties of undefined (reading
 * 'getReader')" and a stack through `ext:core/01_core.js`: that is the Deno runtime, i.e. a headless crawler / link-preview
 * service executing the page's JS without the Fetch/Streams APIs a browser has. Same family as the 2026-10-30 burst of 16
 * "undefined is not an object (evaluating 'parameters.length')" from a crawler. They created harness items and alerts for a
 * defect no user can hit.
 */
const IGNORE: RegExp[] = [
  /^Script error\.?$/i,
  /ResizeObserver loop/i,
  /Failed to fetch/i,
  /Load failed/i,
  /NetworkError/i,
  /AbortError/i,
  /chrome-extension:|moz-extension:|safari-extension:/i,
  // Non-browser JS runtimes (Deno / Node-based renderers, prerender and link-preview bots).
  /\bext:core\//,
  /\bnode:internal\//,
  /deno:(?:core|runtime)\//i,
];

const BOT_UA = /HeadlessChrome|PhantomJS|Googlebot|bingbot|Bingbot|AdsBot|Lighthouse|Prerender|Slackbot|facebookexternalhit|Twitterbot|WhatsApp|Deno\/|node-fetch|undici/i;

/**
 * text = `${message}\n${stack}`; userAgent = navigator.userAgent when known.
 *
 * Each pattern is tried on the message alone (the first line) as well as on the whole text. A bare "Script error." has no
 * ev.error, so the reporter builds its own Error and the joined text is "Script error.\n<the reporter's stack>": the anchored
 * /^Script error\.?$/ never matched that, and those reports got through.
 */
export function isIgnorableWebFailure(text: string, userAgent?: string): boolean {
  const message = text.split('\n', 1)[0];
  return IGNORE.some((re) => re.test(message) || re.test(text)) || (!!userAgent && BOT_UA.test(userAgent));
}

/**
 * Why this report looks like it came from a non-browser JS runtime (a crawler or renderer), or null for a real browser.
 * Such reports are still sent, tagged robot_suspect, so the failure reporter stores them outside events_real (they stay queryable).
 *
 * 2026-12 (h-184aebe5e1): six React #446 ("resourceRoot was expected to exist") reports whose every frame was
 * `eval_script:1:<col>`, with columns matching the live react-dom chunk exactly. A browser reports a <script src> chunk by its
 * URL; only a runtime that fetches the chunk and evals it names it "eval_script". Its document also lacked getRootNode (every
 * browser Next 14 supports has it), which is what makes React's hoistable-resource lookup find no root and throw #446.
 */
export function robotRuntimeReason(text: string, hasGetRootNode: boolean): 'eval_script' | 'no_getRootNode' | null {
  if (/\(eval_script:\d+:\d+\)|\bat eval_script:\d+:\d+/.test(text)) return 'eval_script';
  if (!hasGetRootNode) return 'no_getRootNode';
  return null;
}
