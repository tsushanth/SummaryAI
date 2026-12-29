package com.kreativekoala.summaryai.ui.components

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A refused permission whose dialog Android will not show again must be explained (the button would look dead). */
class TapFeedbackTest {
    @Test fun aRefusalWithNoRationaleIsForGood() {
        assertTrue(TapFeedback.refusedForGood(granted = false, showRationale = false))
    }

    @Test fun aFirstRefusalCanStillBeAskedAgain() {
        assertFalse(TapFeedback.refusedForGood(granted = false, showRationale = true))
    }

    @Test fun aGrantIsNeverARefusal() {
        assertFalse(TapFeedback.refusedForGood(granted = true, showRationale = false))
        assertFalse(TapFeedback.refusedForGood(granted = true, showRationale = true))
    }
}
