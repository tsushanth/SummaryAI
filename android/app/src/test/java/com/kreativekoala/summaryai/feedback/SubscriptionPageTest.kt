package com.kreativekoala.summaryai.feedback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SubscriptionPageTest {
    @Test fun armsTheCancelQuestionOnlyWhenThePageOpened() {
        var armed = 0
        assertTrue(SubscriptionPage.openThen(start = {}, onOpened = { armed++ }))
        assertEquals(1, armed)
        assertFalse(SubscriptionPage.openThen(start = { throw IllegalStateException("no activity") }, onOpened = { armed++ }))
        assertFalse(SubscriptionPage.openThen(start = { throw SecurityException() }, onOpened = { armed++ }))
        assertEquals(1, armed)
    }

    @Test fun cancelTriggerIsTheSharedName() {
        assertEquals("cancel_subscription", ExitFeedback.TRIGGER_CANCEL)
    }
}
