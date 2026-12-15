/**
 * One person's failing actions, told to the failure reporter so the owner sees "this account was refused 18 times" in the daily digest.
 * The account id is always sent: the privacy policy of MeetingMind says error reports carry an account identifier.
 */
import { createUserFailures, personOf } from './userFailures.js';
import { reportUserFailure } from './failureReporter.js';

export const RECORDING_RESULT = 'recording_result';

export const personalFailures = createUserFailures({
  report: (r) => reportUserFailure(r),
  userOf: (req) => personOf(req.user),
  sendRef: () => true,
  skip: /\/api\/(attribution|activation|public)(\/|$)/,
  // The Android app reports a failed upload under its own name; a finished upload ends it.
  ends: { 'POST /api/recordings/:id/complete': ['recording_upload'] },
});

/** A recording finished. `code` is set when there is nothing to read (NO_SPEECH, TOO_SHORT): the app shows it as done, the person got nothing. */
export function noteRecordingResult(userId: string | undefined, code: string | null, source?: string | null): void {
  if (code) personalFailures.refused(userId, RECORDING_RESULT, code, { source: source || 'unknown' });
  else for (const flow of [RECORDING_RESULT, 'recording_failed']) personalFailures.succeeded(userId, flow, { always: true });
}
