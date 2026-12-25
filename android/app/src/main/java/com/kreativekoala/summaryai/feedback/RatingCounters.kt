package com.kreativekoala.summaryai.feedback

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.kreativekoala.summaryai.BuildConfig
import com.kreativekoala.usersignal.CounterEvent
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.LifecycleEvent
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.Transports
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * "Enjoying Meeting Mind?" card events as id-free daily counters, so we can see how often the card is shown and answered.
 * Same server and key as the exit questions (Supabase app_lifecycle.prompt_counters, app "meetingmind"): each event adds 1 to a
 * (day, family, trigger, event) row. No install id, no version, no text. Debug builds send nothing; store robots, emulators and non-Play installs send with the trigger tagged ".robot" (RobotDevice).
 *
 * Fire and forget: a counter that cannot be sent (offline) is lost. These are rare events and the counts are a floor.
 * The app sets ONE Enjoy event listener (Application.onCreate); it calls [onEnjoy] alongside its analytics forwarding.
 */
object RatingCounters {
    /**
     * (trigger, event) for a RatingKit (Play review card) event, or null when it is not counted. Same names as the other apps
     * (coverage gap 2026-12-25): the card's asks and results, each counted success, and why the card was held back.
     * Reason names only; no id, no version, no text.
     */
    fun forRating(event: com.kreativekoala.ratingkit.RatingEvent): Pair<String, LifecycleEvent>? = when (event) {
        is com.kreativekoala.ratingkit.RatingEvent.AskAttempted -> "rating_ask" to LifecycleEvent.SHOWN
        is com.kreativekoala.ratingkit.RatingEvent.FlowResult -> "rating_card" to if (event.likelyShown) LifecycleEvent.SHOWN else LifecycleEvent.IGNORED
        is com.kreativekoala.ratingkit.RatingEvent.FlowRequestFailed -> "rating_request_failed" to LifecycleEvent.SHOWN
        is com.kreativekoala.ratingkit.RatingEvent.MomentRecorded ->
            (if (event.source == com.kreativekoala.ratingkit.RatingEvent.Source.TRACK_PURCHASE) "rating_purchase" else "rating_moment") to LifecycleEvent.SHOWN
        is com.kreativekoala.ratingkit.RatingEvent.Blocked -> "rating_blocked_" + event.reason.name.lowercase(java.util.Locale.US) to LifecycleEvent.IGNORED
        is com.kreativekoala.ratingkit.RatingEvent.Eligible -> null
    }

    /** Counts one RatingKit event (no-op when disabled or not counted). Never throws. Called from the app's RatingKit listener. */
    fun onRating(event: com.kreativekoala.ratingkit.RatingEvent) {
        try { forRating(event)?.let { send(it) } } catch (_: Throwable) {}
    }

    /** (trigger, event) for a RatingKit-Android :enjoy event, or null when it is not counted. [params] carries `step` for enjoy_abandoned. */
    fun forEnjoy(name: String, params: Map<String, String> = emptyMap()): Pair<String, LifecycleEvent>? = when (name) {
        "enjoy_prompt_shown" -> "enjoy" to LifecycleEvent.SHOWN
        "enjoy_yes" -> "enjoy_yes" to LifecycleEvent.ANSWERED
        "enjoy_no" -> "enjoy_no" to LifecycleEvent.ANSWERED
        "enjoy_dismissed" -> "enjoy" to LifecycleEvent.DISMISSED
        "enjoy_skip" -> "enjoy_feedback" to LifecycleEvent.DISMISSED
        "enjoy_feedback_sent" -> "enjoy_feedback_sent" to LifecycleEvent.ANSWERED
        "enjoy_email_opened" -> "enjoy_email_opened" to LifecycleEvent.ANSWERED
        "enjoy_abandoned" -> (if (params["step"] == "feedback") "enjoy_feedback" else "enjoy") to LifecycleEvent.IGNORED
        else -> null
    }

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "rating-counters").apply { isDaemon = true } }
    @Volatile private var enabled = false
    /** Why this install looks like a store robot or a non-Play install (RatingKit RobotDevice), or null. Robots are tagged, not dropped. */
    @Volatile private var robot: String? = null

    /** Call once from Application.onCreate. Sets no listener: the app's single Enjoy listener calls [onEnjoy]. */
    fun init(context: Context) {
        robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(context) } catch (_: Throwable) { null }
        enabled = try {
            !BuildConfig.DEBUG && Build.VERSION.SDK_INT >= 26 && BuildConfig.EXIT_FEEDBACK_KEY.isNotBlank()
        } catch (_: Throwable) {
            false
        }
    }

    /** Counts one Enjoy event (no-op when disabled or not counted). Never throws. */
    fun onEnjoy(name: String, params: Map<String, String>) {
        forEnjoy(name, params)?.let { send(it) }
    }

    private fun isTestLab(context: Context): Boolean =
        try { Settings.System.getString(context.contentResolver, "firebase.test.lab") == "true" } catch (_: Throwable) { false }

    private fun send(counter: Pair<String, LifecycleEvent>) {
        if (!enabled) return
        try {
            val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
            val payload = Payload.CounterPayload(CounterEvent(ExitFeedback.APP_ID, day, FormFamily.PULSE, com.kreativekoala.ratingkit.RobotDevice.tagTrigger(counter.first, robot), counter.second))
            io.execute {
                try { Transports.create(ExitFeedback.BASE_URL, BuildConfig.EXIT_FEEDBACK_KEY).send(payload) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
