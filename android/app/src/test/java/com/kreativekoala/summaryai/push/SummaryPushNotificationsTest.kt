package com.kreativekoala.summaryai.push

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SummaryPushNotificationsTest {
    @Test fun showsOnlyWhenAwayPermittedSwitchOnAndLabelled() {
        assertTrue(SummaryPushNotifications.shouldShow(switchOn = true, appVisible = false, permitted = true, label = "Weekly sync"))
        assertFalse(SummaryPushNotifications.shouldShow(switchOn = false, appVisible = false, permitted = true, label = "Weekly sync"))
        assertFalse(SummaryPushNotifications.shouldShow(switchOn = true, appVisible = true, permitted = true, label = "Weekly sync"))
        assertFalse(SummaryPushNotifications.shouldShow(switchOn = true, appVisible = false, permitted = false, label = "Weekly sync"))
        assertFalse(SummaryPushNotifications.shouldShow(switchOn = true, appVisible = false, permitted = true, label = " "))
        assertFalse(SummaryPushNotifications.shouldShow(switchOn = true, appVisible = false, permitted = true, label = null))
    }

    @Test fun typeMatchesTheServer() {
        // backend/src/services/pushNotifications.ts SUMMARY_READY_PUSH
        assertTrue(SummaryPushNotifications.TYPE == "summary_ready")
    }
}
