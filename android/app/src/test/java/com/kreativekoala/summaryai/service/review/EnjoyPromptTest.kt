package com.kreativekoala.summaryai.service.review

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class EnjoyPromptTest {
    @Test fun hasTextGoesToAnalyticsAsABoolean() {
        assertEquals(mapOf<String, Any>("has_text" to true), EnjoyPrompt.analyticsParams(mapOf("has_text" to "true")))
        assertEquals(mapOf<String, Any>("has_text" to false), EnjoyPrompt.analyticsParams(mapOf("has_text" to "false")))
        assertEquals(mapOf<String, Any>("placement" to "home"), EnjoyPrompt.analyticsParams(mapOf("placement" to "home")))
    }

    private val src = File("src/main/java/com/kreativekoala/summaryai")

    /** Offered only from the settled own-summary moment and the recordings list, never mid-recording or on a paywall. */
    @Test fun askedOnlyFromCalmMoments() {
        val callers = src.walkTopDown().filter { it.extension == "kt" && it.name != "EnjoyPrompt.kt" }
            .filter { it.readText().contains("EnjoyPrompt.maybeShow") || it.readText().contains("Enjoy.maybeShow") }
            .map { it.name }.toSet()
        assertEquals(setOf("ReviewAsk.kt", "RecordingsListScreen.kt"), callers)
        val forbidden = src.walkTopDown().filter {
            it.extension == "kt" && (it.name.contains("Recording") && it.name.contains("Screen") && it.name != "RecordingsListScreen.kt" ||
                it.name.contains("Paywall") || it.name.contains("Onboarding") || it.name.contains("Splash"))
        }
        for (f in forbidden) assertFalse(f.name, f.readText().contains("EnjoyPrompt.maybeShow"))
    }

    @Test fun placementsAreValidIds() {
        for (p in listOf(EnjoyPrompt.PLACEMENT_SUMMARY, EnjoyPrompt.PLACEMENT_HOME)) {
            assertTrue(p, Regex("[a-z0-9_]{1,40}").matches(p))
        }
    }

    /** Every finished own summary is a success for the Enjoy question, recorded before it is offered at the same moment. */
    @Test fun finishedSummaryRecordsASuccessBeforeOffering() {
        val review = File(src, "service/review/ReviewAsk.kt").readText()
        val record = review.indexOf("Enjoy.recordSuccess(it, \"summary_ready\")")
        val show = review.indexOf("EnjoyPrompt.maybeShow(it, EnjoyPrompt.PLACEMENT_SUMMARY)")
        assertTrue(record in 0 until show)
        assertTrue(review.indexOf("RatingKit.trackAction(activity)") in record until show)
    }

    /** No app-side eligibility override on top of the library. */
    @Test fun noEligibilityOverrides() {
        val app = File(src, "MeetingMindApplication.kt").readText()
        for (k in listOf("minSuccesses", "minDistinctDays", "totalSuccesses")) assertFalse(k, app.contains(k))
    }
}
