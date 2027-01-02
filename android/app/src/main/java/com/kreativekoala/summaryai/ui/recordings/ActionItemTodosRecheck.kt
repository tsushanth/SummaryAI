package com.kreativekoala.summaryai.ui.recordings

import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.OffsetDateTime

/**
 * The backend makes to-dos from the summary's action items automatically (services/actionItemTodos.ts, owner decision
 * 2026-12-16) and stamps `recordings.action_item_todos_at`. It does that right AFTER it marks the recording completed,
 * without awaiting it, so the first completed fetch of a fresh recording usually still has the stamp empty. The button
 * then read "Add to Action Items" and a press answered "already in Action Items".
 *
 * After such a fetch the detail screen checks the recording again a few times until the stamp is there, so the button
 * switches to "View in Action Items" as soon as the to-dos exist. If the automatic path failed (it releases the claim),
 * no stamp comes and the button stays "Add", which is right: a press then adds them.
 */
object ActionItemTodosRecheck {
    /** Waits before each follow-up check, about 17 s in all. The automatic path normally finishes within a second. */
    val DELAYS_MS = listOf(1_500L, 3_000L, 5_000L, 8_000L)

    /** A completed recording opened this long after it ended still gets the follow-up checks (opened from the push). */
    const val RECENT_WINDOW_MS = 15 * 60_000L

    /** Completed, has action items, not stamped yet, and not the bundled sample. */
    fun needed(detail: RecordingDetail, isSample: Boolean): Boolean =
        !isSample &&
            detail.recording.status == RecordingStatus.COMPLETED &&
            detail.summary?.actionItems?.isNotEmpty() == true &&
            detail.recording.actionItemTodosAt.isNullOrBlank()

    /** The recording ended (start + duration) within [RECENT_WINDOW_MS] of [nowMs]. Unparseable dates are not recent. */
    fun isRecent(createdAt: String, durationSeconds: Int, nowMs: Long): Boolean {
        val startMs = runCatching { OffsetDateTime.parse(createdAt).toInstant().toEpochMilli() }
            .recoverCatching { Instant.parse(createdAt).toEpochMilli() }
            .getOrNull() ?: return false
        val endMs = startMs + durationSeconds.coerceAtLeast(0) * 1_000L
        return nowMs - endMs in -RECENT_WINDOW_MS..RECENT_WINDOW_MS
    }

    /** Calls [fetch] after each delay until it returns a stamp; null if none came. */
    suspend fun awaitStamp(
        fetch: suspend () -> String?,
        wait: suspend (Long) -> Unit = { delay(it) }
    ): String? {
        for (d in DELAYS_MS) {
            wait(d)
            val stamp = fetch()
            if (!stamp.isNullOrBlank()) return stamp
        }
        return null
    }

    /** [detail] with the stamp filled in; everything else (transcript, summary, playback state) is kept. */
    fun withStamp(detail: RecordingDetail, stamp: String): RecordingDetail =
        detail.copy(recording = detail.recording.copy(actionItemTodosAt = stamp))
}
