package com.kreativekoala.summaryai.service.review

import android.app.Activity
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.summaryai.feedback.ExitFeedback

/**
 * App glue for "Enjoying Meeting Mind?" (RatingKit-Android `:enjoy`). The module owns eligibility (3 own summaries on 3
 * different days, or 5 in total; once per install; never after an answer or two dismissals) and keeps apart from the Play
 * review ask and the WhatsNew card: never in a session where either was shown. One question per session with
 * [ExitFeedback] too.
 *
 * Offered only at calm moments: on the user's own finished summary after it has settled on screen ([ReviewAsk], right after
 * the RatingKit call, so a due review ask always goes first), and on the recordings list after the WhatsNew check. Never
 * while recording, uploading, processing, on onboarding or the paywall. The answer never decides whether Play's review
 * card shows. Answers go to https://kreativekoala.llc/api/feedback (HttpSink).
 */
object EnjoyPrompt {
    /** Where the question was offered (sent with every event and answer). */
    const val PLACEMENT_SUMMARY = "summary_screen"
    const val PLACEMENT_HOME = "home"

    /** One question per session: not after an exit or check-in question, and that check-in waits if this one shows. */
    fun maybeShow(activity: Activity, placement: String): Boolean {
        if (ExitFeedback.promptThisProcess || ExitFeedback.pending.value != null) return false
        val shown = Enjoy.maybeShow(activity, placement)
        if (shown) ExitFeedback.noteOtherPromptShown()
        return shown
    }

    /** The module sends string params; `has_text` goes to analytics as a boolean. Never carries the typed text. */
    fun analyticsParams(params: Map<String, String>): Map<String, Any> =
        params.mapValues { (k, v) -> if (k == "has_text") v.toBoolean() else v }
}
