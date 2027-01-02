package com.kreativekoala.summaryai.service

/** Why a stopped recording is held back from upload until the user chooses what to do with it. */
enum class RecordingProblem { TOO_SHORT, SILENT }

/** Why a recording in progress gets no sound. [code] is the value sent with the record step events. */
enum class MicBlock(val code: String) {
    /** Android mutes this recording, most often because a call or meeting app holds the microphone. */
    SILENCED_BY_SYSTEM("silenced"),
    /** A call is going on (or another app records) while the microphone gives nothing. */
    IN_CALL("in_call"),
    /** Nothing but zero for [RecordingCheck.LIVE_SILENCE_SECONDS] seconds, no other explanation known. */
    ZERO_LEVEL("zero");

    /** Another app has the microphone: sending the meeting bot is the way to record an online meeting. */
    val otherAppHasMic: Boolean get() = this != ZERO_LEVEL
}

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

    /** A live warning appears once the microphone has read nothing but zero for this many seconds in a row. */
    const val LIVE_SILENCE_SECONDS = 10

    /** Level reads per second (the recording service reads the level every 100 ms). */
    const val LEVEL_READS_PER_SECOND = 10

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

    /**
     * True when the last [LIVE_SILENCE_SECONDS] seconds of level reads were all exactly zero. A rolling window: a microphone
     * taken away in the middle of a recording (a call starts) is caught too, not only one that was dead from the start.
     */
    fun liveSilenceWarning(zeroRunSeconds: Int): Boolean = zeroRunSeconds >= LIVE_SILENCE_SECONDS

    /**
     * Why the microphone gives nothing, or null while it works. [systemSilenced] is Android's own report that it is
     * muting this recording (AudioRecordingConfiguration.isClientSilenced): shown at once, no wait. [audioMode] is
     * AudioManager.getMode(); [otherRecordings] counts the other apps' active recordings.
     */
    fun micBlock(systemSilenced: Boolean, audioMode: Int, otherRecordings: Int, zeroRunSeconds: Int): MicBlock? {
        val callLikely = audioMode == MODE_IN_CALL || audioMode == MODE_IN_COMMUNICATION || otherRecordings > 0
        return when {
            systemSilenced -> if (callLikely) MicBlock.IN_CALL else MicBlock.SILENCED_BY_SYSTEM
            liveSilenceWarning(zeroRunSeconds) -> if (callLikely) MicBlock.IN_CALL else MicBlock.ZERO_LEVEL
            else -> null
        }
    }

    /**
     * The reason shown when Stop holds back a silent recording: the live reason if there is one, else "the microphone
     * read exactly zero" when the whole recording peaked at zero. Null for a short recording or a quiet-but-not-dead one.
     */
    fun heldMicBlock(
        problem: RecordingProblem,
        peak: Int?,
        systemSilenced: Boolean,
        audioMode: Int,
        otherRecordings: Int,
        zeroRunSeconds: Int,
    ): MicBlock? {
        if (problem != RecordingProblem.SILENT) return null
        return micBlock(systemSilenced, audioMode, otherRecordings, zeroRunSeconds)
            ?: MicBlock.ZERO_LEVEL.takeIf { isDeadSilence(peak) }
    }

    // AudioManager.MODE_IN_CALL / MODE_IN_COMMUNICATION, repeated so the rule stays a plain JVM function.
    const val MODE_IN_CALL = 2
    const val MODE_IN_COMMUNICATION = 3

    /**
     * A long recording that measured as quiet can still be sent if the user asks: the level reading can be wrong
     * (distant speakers, an unusual microphone) and a real meeting must never be stuck on the phone. Not when the
     * peak is exactly zero: there is no audio in that file to send.
     */
    fun canUploadAnyway(problem: RecordingProblem, durationSeconds: Int, peak: Int? = null): Boolean =
        problem == RecordingProblem.SILENT && durationSeconds >= MIN_SECONDS && !isDeadSilence(peak)
}
