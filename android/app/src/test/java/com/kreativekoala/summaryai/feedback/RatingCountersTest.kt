package com.kreativekoala.summaryai.feedback

import com.kreativekoala.usersignal.LifecycleEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
}
