package com.kreativekoala.summaryai.service.activation

/**
 * Server-side "summary viewed" for the first-party funnel (`activation_events`, same names as the web app):
 *   summary_viewed  state = ok | no_speech   the user's own recording, Summary tab on screen
 *   sample_viewed   state = ok               the bundled sample meeting
 * Sent once per recording per app process, like the web's once-per-tab-session.
 */
object SummaryViewNames {
    const val SUMMARY_VIEWED = "summary_viewed"
    const val SAMPLE_VIEWED = "sample_viewed"
}

/** The event to send for what the Summary tab shows, or null when nothing worth counting is on screen. */
fun summaryViewEvent(onSummaryTab: Boolean, hasSummary: Boolean, hasNoSpeech: Boolean, sample: Boolean): Pair<String, String>? {
    if (!onSummaryTab) return null
    val state = when {
        hasNoSpeech -> "no_speech"
        hasSummary -> "ok"
        else -> return null
    }
    return (if (sample) SummaryViewNames.SAMPLE_VIEWED else SummaryViewNames.SUMMARY_VIEWED) to state
}

object SummaryViews {
    private val seen = java.util.Collections.synchronizedSet(HashSet<String>())

    /** Never throws. */
    fun report(recordingId: String, onSummaryTab: Boolean, hasSummary: Boolean, hasNoSpeech: Boolean, sample: Boolean) {
        try {
            val (name, state) = summaryViewEvent(onSummaryTab, hasSummary, hasNoSpeech, sample) ?: return
            if (!seen.add(recordingId)) return
            RecordSteps.track(name, "state" to state)
        } catch (_: Exception) { }
    }

    internal fun resetForTest() = seen.clear()
}

/**
 * Bearer header for the activation POST, so the server can fill `activation_events.user_id` for signed-in users.
 * The server verifies the token and ignores a bad one (the event is still stored, anonymous). An expired token is
 * not sent; null when signed out.
 */
fun stepAuthHeader(accessToken: String?, expiresAtMillis: Long, nowMillis: Long): String? =
    if (accessToken.isNullOrBlank() || (expiresAtMillis in 1..nowMillis)) null else "Bearer $accessToken"
