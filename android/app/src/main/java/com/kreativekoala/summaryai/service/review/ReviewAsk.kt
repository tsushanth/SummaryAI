package com.kreativekoala.summaryai.service.review

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.ratingkit.RatingPolicy
import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper

/**
 * When MeetingMind asks for a Play review: after the user's own summary has been on screen for a moment.
 * Never at upload (nothing to judge yet), never for the bundled sample, never at app start.
 */
object ReviewAsk {
    /** The first real summary is the moment: no second success or waiting day needed. Then 30 and 60 days apart. */
    val CONFIG = RatingPolicy.Config(minMoments = 1, minDaysSinceFirstOpen = 0, gapsDays = listOf(30, 60))

    /** How long the summary must stay on screen before the ask. */
    const val SETTLE_MILLIS = 1_500L

    private const val PREFS = "mm_review"

    private var seen: SeenSummaries? = null

    /** Call once from Application.onCreate, after Firebase Analytics is initialised. */
    fun init(context: Context) {
        // rating_ask = requested, rating_flow = finished, rating_request_failed = failed. Counters and reasons only.
        // Firebase Analytics plus the id-free daily counters on our own server (feedback/RatingCounters.kt), like the other apps.
        RatingKit.setEventListener {
            FirebaseAnalyticsHelper.logCustom(it.analyticsName, it.analyticsParams)
            com.kreativekoala.summaryai.feedback.RatingCounters.onRating(it)
        }
        RatingKit.init(context, appId = "meetingmind", config = CONFIG)
        seen = SeenSummaries(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))
    }

    /** The summary of [recordingId] is visible and has been for [SETTLE_MILLIS]. */
    fun onSummaryOnScreen(activity: Activity?, recordingId: String) {
        // Each recording counts once. A reopened one only picks up an ask that was lost when its screen closed.
        if (seen?.firstTime(recordingId) == true) {
            // Before the Enjoy question below, so its answer carries last_action=summary (feedback/Trail.kt).
            com.kreativekoala.summaryai.feedback.Trail.summaryShown(recordingId)
            // The same success moment makes "Enjoying Meeting Mind?" eligible for this session (library rule: any finished action).
            activity?.let { Enjoy.recordSuccess(it, "summary_ready") }
            RatingKit.trackAction(activity)
            // Calm moment for Play's update dialog: only marks it; the next return to the recordings list may use it.
            com.kreativekoala.update.InAppUpdate.noteCalmMoment()
        } else {
            RatingKit.askIfPending(activity)
        }
        // Same calm moment, after the review ask: shows only if the review flow was not requested this session.
        activity?.let { EnjoyPrompt.maybeShow(it, EnjoyPrompt.PLACEMENT_SUMMARY) }
    }

    /** A visible failure: stay quiet for a while. */
    fun onVisibleError() = RatingKit.reportError()
}

/** True when the user is looking at a finished summary, with content, of their own recording. */
fun isOwnSummaryShown(detail: RecordingDetail?, isSample: Boolean, onSummaryTab: Boolean): Boolean {
    if (isSample || !onSummaryTab || detail == null) return false
    if (detail.recording.status != RecordingStatus.COMPLETED) return false
    if (detail.transcript?.hasNoSpeech == true) return false
    val summary = detail.summary ?: return false
    return summary.hasKeyPoints || summary.hasActionItems ||
        !summary.shortSummary.isNullOrBlank() || !summary.detailedSummary.isNullOrBlank()
}

/** Which recordings have already counted as a review moment. Keeps the newest [limit] ids. */
class SeenSummaries(private val prefs: SharedPreferences, private val limit: Int = 200) {
    @Synchronized
    fun firstTime(recordingId: String): Boolean {
        val ids = prefs.getString(KEY, "").orEmpty().split('\n').filter { it.isNotEmpty() }
        if (recordingId in ids) return false
        prefs.edit().putString(KEY, (ids + recordingId).takeLast(limit).joinToString("\n")).apply()
        return true
    }

    private companion object {
        const val KEY = "counted_summaries"
    }
}
