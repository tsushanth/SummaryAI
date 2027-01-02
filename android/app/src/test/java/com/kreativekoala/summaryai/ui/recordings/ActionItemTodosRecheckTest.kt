package com.kreativekoala.summaryai.ui.recordings

import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.ui.intelligence.actionItemsButtonOpensTodos
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/**
 * A fresh recording's first completed fetch has no `action_item_todos_at` yet, because the backend makes the to-dos just
 * after marking it completed. The detail screen checks again until the stamp comes, so the button reads "View in Action
 * Items" instead of "Add to Action Items" (whose press then only said "already in Action Items").
 */
class ActionItemTodosRecheckTest {
    private fun detail(
        status: RecordingStatus = RecordingStatus.COMPLETED,
        actionItems: List<String> = listOf("Send the budget"),
        stamp: String? = null,
        createdAt: String = "2026-12-27T06:00:00Z",
        durationSeconds: Int = 60
    ) = RecordingDetail(
        recording = Recording(
            id = "r", title = "t", durationSeconds = durationSeconds, status = status, audioUrl = null,
            createdAt = createdAt, actionItemTodosAt = stamp
        ),
        transcript = null,
        summary = Summary("s", "short", null, emptyList(), actionItems, emptyList())
    )

    @Test fun recheckOnlyForACompletedUnstampedRecordingWithActionItems() {
        assertTrue(ActionItemTodosRecheck.needed(detail(), isSample = false))
        assertFalse(ActionItemTodosRecheck.needed(detail(stamp = "2026-12-27T06:01:00Z"), isSample = false))
        assertFalse(ActionItemTodosRecheck.needed(detail(actionItems = emptyList()), isSample = false))
        assertFalse(ActionItemTodosRecheck.needed(detail(status = RecordingStatus.SUMMARIZING), isSample = false))
        assertFalse(ActionItemTodosRecheck.needed(detail(status = RecordingStatus.FAILED), isSample = false))
        assertFalse(ActionItemTodosRecheck.needed(detail(), isSample = true))
        assertFalse(ActionItemTodosRecheck.needed(detail().copy(summary = null), isSample = false))
    }

    @Test fun recentMeansEndedWithinFifteenMinutes() {
        val start = Instant.parse("2026-12-27T06:00:00Z").toEpochMilli()
        // 1-hour meeting that ended 10 minutes ago: recent, although it started 70 minutes ago.
        assertTrue(ActionItemTodosRecheck.isRecent("2026-12-27T06:00:00Z", 3600, start + 70 * 60_000L))
        assertTrue(ActionItemTodosRecheck.isRecent("2026-12-27T06:00:00.123+00:00", 60, start + 2 * 60_000L))
        assertFalse(ActionItemTodosRecheck.isRecent("2026-12-27T06:00:00Z", 60, start + 60 * 60_000L))
        assertFalse(ActionItemTodosRecheck.isRecent("not a date", 60, start))
    }

    @Test fun awaitStampStopsAtTheFirstStamp() = runBlocking {
        val answers = ArrayDeque(listOf(null, "", "2026-12-27T06:01:00Z", "later"))
        val waits = mutableListOf<Long>()
        val stamp = ActionItemTodosRecheck.awaitStamp(fetch = { answers.removeFirst() }, wait = { waits += it })
        assertEquals("2026-12-27T06:01:00Z", stamp)
        assertEquals(ActionItemTodosRecheck.DELAYS_MS.take(3), waits)
    }

    @Test fun awaitStampGivesUpWhenTheAutomaticPathFailed() = runBlocking {
        var calls = 0
        val stamp = ActionItemTodosRecheck.awaitStamp(fetch = { calls++; null }, wait = {})
        assertNull(stamp)
        assertEquals(ActionItemTodosRecheck.DELAYS_MS.size, calls)
    }

    @Test fun theStampedDetailSwitchesTheButtonToView() {
        val before = detail()
        assertFalse(actionItemsButtonOpensTodos(before.recording.actionItemTodosAt, todosMadeThisSession = false))
        val after = ActionItemTodosRecheck.withStamp(before, "2026-12-27T06:01:00Z")
        assertTrue(actionItemsButtonOpensTodos(after.recording.actionItemTodosAt, todosMadeThisSession = false))
        assertEquals(before.summary, after.summary)
        assertEquals(before.recording.copy(actionItemTodosAt = "2026-12-27T06:01:00Z"), after.recording)
    }
}
