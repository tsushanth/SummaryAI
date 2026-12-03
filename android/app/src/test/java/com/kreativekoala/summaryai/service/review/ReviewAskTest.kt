package com.kreativekoala.summaryai.service.review

import com.kreativekoala.ratingkit.RatingPolicy
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.domain.model.Transcript
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewAskTest {
    private fun summary(text: String = "We agreed the plan.") =
        Summary("s", text, null, emptyList(), emptyList(), emptyList())

    private fun detail(
        status: RecordingStatus = RecordingStatus.COMPLETED,
        summary: Summary? = summary(),
        noSpeech: Boolean = false
    ) = RecordingDetail(
        recording = Recording("r", "Weekly sync", 60, status, null, "2026-12-03T00:00:00Z"),
        transcript = Transcript("t", if (noSpeech) "" else "hello", emptyList(), "en", if (noSpeech) 0 else 1),
        summary = summary
    )

    @Test fun ownFinishedSummaryOnItsTabCounts() =
        assertTrue(isOwnSummaryShown(detail(), isSample = false, onSummaryTab = true))

    @Test fun nothingBeforeASummaryExists() {
        assertFalse(isOwnSummaryShown(null, isSample = false, onSummaryTab = true))
        assertFalse(isOwnSummaryShown(detail(summary = null), isSample = false, onSummaryTab = true))
        assertFalse(isOwnSummaryShown(detail(summary = summary("")), isSample = false, onSummaryTab = true))
    }

    @Test fun unfinishedOrFailedRecordingsDoNotCount() {
        RecordingStatus.values().filter { it != RecordingStatus.COMPLETED }.forEach {
            assertFalse(it.name, isOwnSummaryShown(detail(status = it), isSample = false, onSummaryTab = true))
        }
    }

    @Test fun sampleOtherTabAndSilentAudioDoNotCount() {
        assertFalse(isOwnSummaryShown(detail(), isSample = true, onSummaryTab = true))
        assertFalse(isOwnSummaryShown(detail(), isSample = false, onSummaryTab = false))
        assertFalse(isOwnSummaryShown(detail(noSpeech = true), isSample = false, onSummaryTab = true))
    }

    @Test fun eachRecordingCountsOnceAcrossRestarts() {
        val prefs = FakeSharedPreferences()
        assertTrue(SeenSummaries(prefs).firstTime("a"))
        assertFalse(SeenSummaries(prefs).firstTime("a"))
        assertTrue(SeenSummaries(prefs).firstTime("b"))
    }

    @Test fun onlyTheNewestIdsAreKept() {
        val seen = SeenSummaries(FakeSharedPreferences(), limit = 2)
        listOf("a", "b", "c").forEach { seen.firstTime(it) }
        assertFalse(seen.firstTime("c"))
        assertTrue(seen.firstTime("a"))
    }

    @Test fun theFirstSummaryIsEnoughToAskOnTheFirstDay() {
        val now = 1_000_000_000_000L
        val state = RatingPolicy.State(firstOpenAt = now - 60_000, moments = 1)
        assertEquals(RatingPolicy.Decision.Ask, RatingPolicy.decide(state, now, ReviewAsk.CONFIG, RatingPolicy.Trigger.MOMENT))
    }
}
