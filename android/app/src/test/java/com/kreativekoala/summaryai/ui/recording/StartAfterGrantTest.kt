package com.kreativekoala.summaryai.ui.recording

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StartAfterGrantTest {
    @Test fun aGrantAnsweringARecordTapStartsRecording() {
        val s = StartAfterGrant()
        s.request()
        assertTrue(s.onPermissionResult(granted = true))
    }

    @Test fun aDenialAnsweringARecordTapNeverStarts() {
        val s = StartAfterGrant()
        s.request()
        assertFalse(s.onPermissionResult(granted = false))
    }

    @Test fun aGrantWithNoRecordTapOnlyAllowsTheMicrophone() {
        assertFalse(StartAfterGrant().onPermissionResult(granted = true))
    }

    @Test fun theTapIsUsedUpByTheFirstAnswer() {
        val s = StartAfterGrant()
        s.request()
        assertFalse(s.onPermissionResult(granted = false))
        // The user later allows the microphone from Settings or the Grant permission button: no surprise recording.
        assertFalse(s.onPermissionResult(granted = true))
    }

    @Test fun aSecondGrantAfterTheStartDoesNotStartAgain() {
        val s = StartAfterGrant()
        s.request()
        assertTrue(s.onPermissionResult(granted = true))
        assertFalse(s.onPermissionResult(granted = true))
    }
}
