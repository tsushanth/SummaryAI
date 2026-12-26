package com.kreativekoala.summaryai.service.activation

import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Test

class GuestFlowTrackerTest {
    private val firebase = mutableListOf<Pair<String, Map<String, Any>>>()
    private val server = mutableListOf<Pair<String, Map<String, Any>>>()
    private val t = GuestFlowTracker(FakeSharedPreferences(), { n, p -> firebase += n to p }, { n, p -> server += n to p.toMap() })

    @Test fun fullGuestFunnelFiresEachStepOnce() {
        t.recordingStarted(guest = true); t.recordingStarted(guest = true)
        t.getSummaryTapped()
        t.signedIn("google"); t.signedIn("google")
        t.summaryViewed(); t.summaryViewed()
        assertEquals(
            listOf(GuestFlowEvents.RECORD_BEFORE_SIGNUP, GuestFlowEvents.GET_SUMMARY_TAPPED, GuestFlowEvents.SIGNUP_AFTER_RECORDING, GuestFlowEvents.FIRST_SUMMARY_AFTER_SIGNUP),
            firebase.map { it.first }
        )
        assertEquals(mapOf("method" to "google", "from" to "summary"), firebase[2].second)
        assertEquals(listOf("record_clicked", "signup_done", "record_clicked"), server.map { it.first })
        assertEquals("summary", server[1].second["from"])
        assertEquals("first_summary_guest", server[2].second["step"])
    }

    @Test fun signedInUsersWhoNeverRecordedAsGuestsAreNotCounted() {
        t.recordingStarted(guest = false)
        t.signedIn("email")
        t.summaryViewed()
        assertEquals(emptyList<String>(), firebase.map { it.first })
        assertEquals(emptyList<String>(), server.map { it.first })
    }

    @Test fun signInWithoutTheSummaryAskIsTaggedOther() {
        t.recordingStarted(guest = true)
        t.signedIn("email")
        assertEquals("other", firebase.last().second["from"])
    }
}
