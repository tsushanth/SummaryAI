package com.kreativekoala.summaryai.feedback

import com.kreativekoala.usersignal.LifecycleEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import com.kreativekoala.ratingkit.RatingEvent as E
import org.junit.Test
import java.io.File

class RatingCountersTest {
    @Test fun enjoyEventsBecomeCounters() {
        assertEquals("enjoy" to LifecycleEvent.SHOWN, RatingCounters.forEnjoy("enjoy_prompt_shown"))
        assertEquals("enjoy_yes" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_yes"))
        assertEquals("enjoy_no" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_no"))
        assertEquals("enjoy" to LifecycleEvent.DISMISSED, RatingCounters.forEnjoy("enjoy_dismissed"))
    }

    @Test fun feedbackStepEventsBecomeCounters() {
        assertEquals("enjoy_feedback" to LifecycleEvent.DISMISSED, RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "button")))
        assertEquals("enjoy_feedback" to LifecycleEvent.DISMISSED, RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "close")))
        assertEquals("enjoy_feedback_sent" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_feedback_sent", mapOf("has_text" to "true")))
        assertEquals("enjoy_email_opened" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_email_opened", mapOf("has_text" to "false")))
    }

    @Test fun abandonedCountsOnTheStepItWasLeftOn() {
        assertEquals("enjoy" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "question", "how" to "detached")))
        assertEquals("enjoy_feedback" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "feedback", "how" to "host_dismiss")))
        assertEquals("enjoy" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned"))
    }

    @Test fun unknownEventsAreNotCounted() {
        assertNull(RatingCounters.forEnjoy("enjoy_something_new"))
        assertNull(RatingCounters.forEnjoy(""))
    }

    @Test fun triggersPassTheServerPattern() {
        val names = listOf("enjoy_prompt_shown", "enjoy_yes", "enjoy_no", "enjoy_dismissed", "enjoy_skip", "enjoy_feedback_sent", "enjoy_email_opened")
        val triggers = names.mapNotNull { RatingCounters.forEnjoy(it)?.first } +
            listOfNotNull(RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "feedback"))?.first)
        assertEquals(names.size + 1, triggers.size)
        for (t in triggers) assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
    }

    @Test fun exactlyOneEnjoyListenerAndItCounts() {
        val src = File("src/main").walkTopDown().filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .sumOf { Regex("Enjoy\\.setEventListener").findAll(it.readText()).count() }
        assertEquals(1, src)
        val app = File("src/main/java/com/kreativekoala/summaryai/MeetingMindApplication.kt").readText()
        assertTrue(app.contains("RatingCounters.init(this)"))
        assertTrue(app.contains("RatingCounters.onEnjoy(name, params)"))
    }

    @Test fun reviewCardEventsBecomeCounters() {
        val S = com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_ACTION
        assertEquals("rating_ask" to com.kreativekoala.usersignal.LifecycleEvent.SHOWN, RatingCounters.forRating(E.AskAttempted(S, 1)))
        assertEquals("rating_card" to com.kreativekoala.usersignal.LifecycleEvent.SHOWN, RatingCounters.forRating(E.FlowResult(S, 1500, true)))
        assertEquals("rating_card" to com.kreativekoala.usersignal.LifecycleEvent.IGNORED, RatingCounters.forRating(E.FlowResult(S, 80, false)))
        assertEquals("rating_request_failed" to com.kreativekoala.usersignal.LifecycleEvent.SHOWN, RatingCounters.forRating(E.FlowRequestFailed(S)))
        assertEquals("rating_moment" to com.kreativekoala.usersignal.LifecycleEvent.SHOWN, RatingCounters.forRating(E.MomentRecorded(S, 1)))
        assertEquals("rating_purchase" to com.kreativekoala.usersignal.LifecycleEvent.SHOWN,
            RatingCounters.forRating(E.MomentRecorded(com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_PURCHASE, 0)))
        assertEquals("rating_blocked_too_early" to com.kreativekoala.usersignal.LifecycleEvent.IGNORED,
            RatingCounters.forRating(E.Blocked(S, com.kreativekoala.ratingkit.RatingEvent.BlockReason.TOO_EARLY)))
        org.junit.Assert.assertNull(RatingCounters.forRating(E.Eligible(S)))
        for (r in com.kreativekoala.ratingkit.RatingEvent.BlockReason.values()) {
            val t = RatingCounters.forRating(E.Blocked(S, r))!!.first + ".robot_maybe"
            org.junit.Assert.assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
        }
    }

    @Test fun aRecentErrorBlockAlsoCountsItsCause() {
        // 2027-01-01: rating_blocked_recent_error had no error attached, so no block could be tied to a failure. The total stays;
        // rating_err.<code> goes out with it (same event), so the split adds up to the total.
        val err = com.kreativekoala.ratingkit.RatingEvent.Blocked(com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_ACTION, com.kreativekoala.ratingkit.RatingEvent.BlockReason.RECENT_ERROR)
        val total = RatingCounters.forRating(err)!!
        org.junit.Assert.assertEquals(listOf(total, "rating_err.unknown" to total.second), RatingCounters.countersFor(err))
        org.junit.Assert.assertEquals("rating_err.build_failed", RatingCounters.causeTrigger(com.kreativekoala.ratingkit.RatingEvent.BlockReason.RECENT_ERROR, "build_failed"))
        org.junit.Assert.assertEquals("rating_err.unknown", RatingCounters.causeTrigger(com.kreativekoala.ratingkit.RatingEvent.BlockReason.RECENT_ERROR, "Bad code!"))
        org.junit.Assert.assertNull(RatingCounters.causeTrigger(com.kreativekoala.ratingkit.RatingEvent.BlockReason.COOLDOWN, "build_failed"))
        val cool = com.kreativekoala.ratingkit.RatingEvent.Blocked(com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_ACTION, com.kreativekoala.ratingkit.RatingEvent.BlockReason.COOLDOWN)
        org.junit.Assert.assertEquals(listOfNotNull(RatingCounters.forRating(cool)), RatingCounters.countersFor(cool))
        val ask = com.kreativekoala.ratingkit.RatingEvent.AskAttempted(com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_ACTION, 1)
        org.junit.Assert.assertEquals(listOfNotNull(RatingCounters.forRating(ask)), RatingCounters.countersFor(ask))
    }
}
