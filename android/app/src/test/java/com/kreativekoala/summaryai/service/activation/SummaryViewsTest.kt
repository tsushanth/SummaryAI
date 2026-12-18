package com.kreativekoala.summaryai.service.activation

import com.google.gson.JsonParser
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class SummaryViewsTest {
    private val sent = ArrayList<String>()

    @Before fun setUp() {
        SummaryViews.resetForTest()
        RecordSteps.install(RecordStepReporter(FakeSharedPreferences(), "1.7.30", testDevice = false) { sent += it })
    }

    @After fun tearDown() = RecordSteps.install(null)

    @Test fun eventForWhatTheTabShows() {
        assertEquals("summary_viewed" to "ok", summaryViewEvent(true, hasSummary = true, hasNoSpeech = false, sample = false))
        assertEquals("summary_viewed" to "no_speech", summaryViewEvent(true, hasSummary = true, hasNoSpeech = true, sample = false))
        assertEquals("sample_viewed" to "ok", summaryViewEvent(true, hasSummary = true, hasNoSpeech = false, sample = true))
        assertNull(summaryViewEvent(false, hasSummary = true, hasNoSpeech = false, sample = false))
        assertNull(summaryViewEvent(true, hasSummary = false, hasNoSpeech = false, sample = false))
    }

    /** Names must be on the server allow-list (backend/src/services/activationEvents.ts) or the row is dropped. */
    @Test fun sendsOncePerRecordingWithAnAllowListedName() {
        SummaryViews.report("rec-1", onSummaryTab = false, hasSummary = true, hasNoSpeech = false, sample = false)
        SummaryViews.report("rec-1", onSummaryTab = true, hasSummary = true, hasNoSpeech = false, sample = false)
        SummaryViews.report("rec-1", onSummaryTab = true, hasSummary = true, hasNoSpeech = false, sample = false)
        SummaryViews.report("rec-2", onSummaryTab = true, hasSummary = true, hasNoSpeech = false, sample = false)
        assertEquals(2, sent.size)
        val json = JsonParser.parseString(sent.first()).asJsonObject
        assertEquals("summary_viewed", json["name"].asString)
        assertEquals("ok", json["props"].asJsonObject["state"].asString)
        assert(json["user_id"] == null && json["email"] == null) // the account comes only from the verified token
    }

    @Test fun authHeaderOnlyForAnUnexpiredToken() {
        assertEquals("Bearer abc", stepAuthHeader("abc", expiresAtMillis = 2_000, nowMillis = 1_000))
        assertEquals("Bearer abc", stepAuthHeader("abc", expiresAtMillis = 0, nowMillis = 1_000)) // expiry unknown
        assertNull(stepAuthHeader("abc", expiresAtMillis = 500, nowMillis = 1_000))
        assertNull(stepAuthHeader(null, expiresAtMillis = 2_000, nowMillis = 1_000))
        assertNull(stepAuthHeader(" ", expiresAtMillis = 2_000, nowMillis = 1_000))
    }
}
