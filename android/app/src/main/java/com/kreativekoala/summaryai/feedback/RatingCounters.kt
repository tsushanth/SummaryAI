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
 * (day, family, trigger, event) row. No install id, no version, no text. Debug builds and Test Lab robots send nothing.
 *
 * Fire and forget: a counter that cannot be sent (offline) is lost. These are rare events and the counts are a floor.
 * The app sets ONE Enjoy event listener (Application.onCreate); it calls [onEnjoy] alongside its analytics forwarding.
 */
object RatingCounters {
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

    /** Call once from Application.onCreate. Sets no listener: the app's single Enjoy listener calls [onEnjoy]. */
    fun init(context: Context) {
        enabled = try {
            !BuildConfig.DEBUG && Build.VERSION.SDK_INT >= 26 && BuildConfig.EXIT_FEEDBACK_KEY.isNotBlank() && !isTestLab(context)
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
            val payload = Payload.CounterPayload(CounterEvent(ExitFeedback.APP_ID, day, FormFamily.PULSE, counter.first, counter.second))
            io.execute {
                try { Transports.create(ExitFeedback.BASE_URL, BuildConfig.EXIT_FEEDBACK_KEY).send(payload) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
