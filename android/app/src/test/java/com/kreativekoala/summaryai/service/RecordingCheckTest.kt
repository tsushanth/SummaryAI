package com.kreativekoala.summaryai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordingCheckTest {
    @Test fun underTenSecondsIsHeldHoweverLoud() {
        for (seconds in listOf(0, 1, 4, 9)) {
            assertEquals(RecordingProblem.TOO_SHORT, RecordingCheck.problem(seconds, 20_000))
            assertEquals(RecordingProblem.TOO_SHORT, RecordingCheck.problem(seconds, null))
        }
    }

    @Test fun tenSecondsWithSoundIsUploaded() {
        assertNull(RecordingCheck.problem(10, RecordingCheck.SILENT_PEAK))
        assertNull(RecordingCheck.problem(3600, 12_000))
    }

    @Test fun aMutedOrEmptyRoomRecordingIsHeld() {
        assertEquals(RecordingProblem.SILENT, RecordingCheck.problem(10, 0))
        assertEquals(RecordingProblem.SILENT, RecordingCheck.problem(600, RecordingCheck.SILENT_PEAK - 1))
    }

    @Test fun aLevelThatCouldNotBeMeasuredNeverBlocksAnUpload() {
        assertNull(RecordingCheck.problem(30, null))
    }

    @Test fun onlyALongSilentRecordingCanBeSentAnyway() {
        assertTrue(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 10))
        assertFalse(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 9))
        assertFalse(RecordingCheck.canUploadAnyway(RecordingProblem.TOO_SHORT, 9))
    }

    @Test fun anExactlyZeroPeakCanNeverBeSentAnyway() {
        assertEquals(RecordingProblem.SILENT, RecordingCheck.problem(60, 0))
        assertFalse(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 60, peak = 0))
    }

    @Test fun aLowButNonZeroPeakKeepsTheSameThresholdAndUploadAnyway() {
        assertEquals(RecordingProblem.SILENT, RecordingCheck.problem(60, 1))
        assertEquals(RecordingProblem.SILENT, RecordingCheck.problem(60, RecordingCheck.SILENT_PEAK - 1))
        assertNull(RecordingCheck.problem(60, RecordingCheck.SILENT_PEAK))
        assertTrue(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 60, peak = 1))
        assertTrue(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 60, peak = RecordingCheck.SILENT_PEAK - 1))
        assertTrue(RecordingCheck.canUploadAnyway(RecordingProblem.SILENT, 60, peak = null))
    }

    @Test fun liveWarningNeedsTenSecondsInARowOfExactlyZero() {
        assertFalse(RecordingCheck.liveSilenceWarning(0))
        assertFalse(RecordingCheck.liveSilenceWarning(9))
        assertTrue(RecordingCheck.liveSilenceWarning(10))
        assertTrue(RecordingCheck.liveSilenceWarning(300))
    }

    @Test fun aWorkingMicrophoneHasNoBlock() {
        assertNull(RecordingCheck.micBlock(systemSilenced = false, audioMode = 0, otherRecordings = 0, zeroRunSeconds = 0))
        assertNull(RecordingCheck.micBlock(systemSilenced = false, audioMode = 0, otherRecordings = 0, zeroRunSeconds = 9))
        // A call alone does not mean the mic is taken: only a mute or ten seconds of zero do.
        assertNull(RecordingCheck.micBlock(systemSilenced = false, audioMode = RecordingCheck.MODE_IN_COMMUNICATION, otherRecordings = 1, zeroRunSeconds = 3))
    }

    @Test fun androidMutingUsIsShownAtOnceWithoutWaiting() {
        assertEquals(MicBlock.SILENCED_BY_SYSTEM, RecordingCheck.micBlock(true, 0, 0, 0))
        assertEquals(MicBlock.IN_CALL, RecordingCheck.micBlock(true, RecordingCheck.MODE_IN_CALL, 0, 0))
        assertEquals(MicBlock.IN_CALL, RecordingCheck.micBlock(true, 0, 1, 0))
    }

    @Test fun tenSecondsOfZeroIsACallWhenACallOrOtherRecordingIsGoingOn() {
        assertEquals(MicBlock.ZERO_LEVEL, RecordingCheck.micBlock(false, 0, 0, 10))
        assertEquals(MicBlock.IN_CALL, RecordingCheck.micBlock(false, RecordingCheck.MODE_IN_COMMUNICATION, 0, 10))
        assertEquals(MicBlock.IN_CALL, RecordingCheck.micBlock(false, 0, 2, 10))
    }

    @Test fun onlyAnotherAppHoldingTheMicOffersJoinMeeting() {
        assertTrue(MicBlock.SILENCED_BY_SYSTEM.otherAppHasMic)
        assertTrue(MicBlock.IN_CALL.otherAppHasMic)
        assertFalse(MicBlock.ZERO_LEVEL.otherAppHasMic)
    }

    @Test
    fun `a held silent recording says why the microphone gave nothing`() {
        val silent = RecordingProblem.SILENT
        // A call holds the mic: the live reason is kept after the pause.
        assertEquals(MicBlock.IN_CALL, RecordingCheck.heldMicBlock(silent, 0, systemSilenced = true, audioMode = 3, otherRecordings = 0, zeroRunSeconds = 0))
        assertEquals(MicBlock.SILENCED_BY_SYSTEM, RecordingCheck.heldMicBlock(silent, 0, true, 0, 0, 0))
        // No live reason, but the whole recording read exactly zero.
        assertEquals(MicBlock.ZERO_LEVEL, RecordingCheck.heldMicBlock(silent, 0, false, 0, 0, 3))
        // Quiet but not dead, or unmeasured: the general "could not hear anything" text stays.
        assertNull(RecordingCheck.heldMicBlock(silent, 120, false, 0, 0, 0))
        assertNull(RecordingCheck.heldMicBlock(silent, null, false, 0, 0, 0))
        // Too short is never about the microphone.
        assertNull(RecordingCheck.heldMicBlock(RecordingProblem.TOO_SHORT, 0, true, 3, 1, 20))
    }
}
