package com.kreativekoala.summaryai.service

/** Why a stopped recording is held back from upload until the user chooses what to do with it. */
enum class RecordingProblem { TOO_SHORT, SILENT }

/**
 * Looked at when the user taps Stop. A recording that would only come back as "no speech" is not uploaded; the
 * recorder is paused (nothing is finalised or deleted) and the user chooses to keep going or to record again.
 */
object RecordingCheck {
    const val MIN_SECONDS = 10

    /** 1% of full scale. A muted or covered microphone and an empty room stay under it; speech is far above it. */
    const val SILENT_PEAK = 328

    /** The first MediaRecorder level read always returns 0, so one read says nothing. */
    const val MIN_LEVEL_SAMPLES = 2

    /** A live warning appears once the recording has run this long without a single non-zero level reading. */
    const val LIVE_SILENCE_SECONDS = 10

    /**
     * PROPOSED wording for the live warning, English only, NOT yet approved by the owner. When approved it moves to
     * strings.xml with translations in every values-* folder (LocalizationParityTest requires them), and this constant goes.
     */
    const val LIVE_SILENCE_WARNING_TEXT = // i18n-ok
        "The microphone seems to be capturing nothing. Check that it is not covered or switched off."

    /** [peak] is the loudest level of the whole recording (0..32767), null when it could not be measured. */
    fun problem(durationSeconds: Int, peak: Int?): RecordingProblem? = when {
        durationSeconds < MIN_SECONDS -> RecordingProblem.TOO_SHORT
        peak != null && peak < SILENT_PEAK -> RecordingProblem.SILENT
        else -> null
    }

    /**
     * Exactly zero means the microphone delivered no signal at all (blocked, muted by the system, held by another app);
     * even a quiet room reads above zero. Only this case is certain enough to refuse an upload.
     */
    fun isDeadSilence(peak: Int?): Boolean = peak == 0

    /** True while a recording in progress has read nothing but zero for [LIVE_SILENCE_SECONDS] seconds. */
    fun liveSilenceWarning(durationSeconds: Int, peak: Int?): Boolean =
        isDeadSilence(peak) && durationSeconds >= LIVE_SILENCE_SECONDS

    /**
     * A long recording that measured as quiet can still be sent if the user asks: the level reading can be wrong
     * (distant speakers, an unusual microphone) and a real meeting must never be stuck on the phone. Not when the
     * peak is exactly zero: there is no audio in that file to send.
     */
    fun canUploadAnyway(problem: RecordingProblem, durationSeconds: Int, peak: Int? = null): Boolean =
        problem == RecordingProblem.SILENT && durationSeconds >= MIN_SECONDS && !isDeadSilence(peak)
}
