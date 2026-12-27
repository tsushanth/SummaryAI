package com.kreativekoala.summaryai.service.activation

import android.content.Context
import android.content.SharedPreferences

/**
 * Funnel events for record-first (owner 2026-12-25). Firebase (act_*) and the server table (activation_events), with the
 * same privacy contract as [ActivationTracker]: names, booleans and short words only.
 *
 *   act_record_before_signup      Firebase, once: a recording started with no account
 *                                 server: first_recording_started with guest=true (every guest start)
 *   act_get_summary_tapped        Firebase + server record_clicked step=get_summary: the sign-up ask at "Get summary"
 *   act_signup_after_recording    Firebase, once + server signup_done from=summary: signed up after a guest recording
 *   act_first_summary_after_signup Firebase, once + server record_clicked step=first_summary_guest
 */
object GuestFlowEvents {
    const val RECORD_BEFORE_SIGNUP = "act_record_before_signup"
    const val GET_SUMMARY_TAPPED = "act_get_summary_tapped"
    const val SIGNUP_AFTER_RECORDING = "act_signup_after_recording"
    const val FIRST_SUMMARY_AFTER_SIGNUP = "act_first_summary_after_signup"
}

class GuestFlowTracker(
    private val prefs: SharedPreferences,
    private val firebase: (String, Map<String, Any>) -> Unit,
    private val server: (String, Array<Pair<String, Any>>) -> Unit,
) {
    private fun once(key: String): Boolean {
        if (prefs.getBoolean(key, false)) return false
        prefs.edit().putBoolean(key, true).apply()
        return true
    }

    /** A recording really started; [guest] = no account yet. */
    fun recordingStarted(guest: Boolean) {
        if (!guest) return
        prefs.edit().putBoolean(K_RECORDED_AS_GUEST, true).apply()
        if (once(K_RECORD_EVENT)) firebase(GuestFlowEvents.RECORD_BEFORE_SIGNUP, emptyMap())
    }

    fun getSummaryTapped() {
        prefs.edit().putBoolean(K_ASKED_AT_SUMMARY, true).apply()
        firebase(GuestFlowEvents.GET_SUMMARY_TAPPED, emptyMap())
        server(RecordStepNames.CLICKED, arrayOf("step" to "get_summary"))
    }

    /** Sign-in or sign-up finished. Counted as sign-up after recording only when a guest recording came first. */
    fun signedIn(method: String) {
        if (!prefs.getBoolean(K_RECORDED_AS_GUEST, false)) return
        if (!once(K_SIGNUP_EVENT)) return
        val from = if (prefs.getBoolean(K_ASKED_AT_SUMMARY, false)) "summary" else "other"
        firebase(GuestFlowEvents.SIGNUP_AFTER_RECORDING, mapOf("method" to method, "from" to from))
        server("signup_done", arrayOf("from" to from, "method" to method, "guest" to true))
    }

    /** The user's own summary was shown; counted once, only after a guest recording and sign-up. */
    fun summaryViewed() {
        if (!prefs.getBoolean(K_SIGNUP_EVENT, false)) return
        if (!once(K_SUMMARY_EVENT)) return
        firebase(GuestFlowEvents.FIRST_SUMMARY_AFTER_SIGNUP, emptyMap())
        server(RecordStepNames.CLICKED, arrayOf("step" to "first_summary_guest"))
    }

    companion object {
        const val PREFS_NAME = "mm_guest_flow"
        private const val K_RECORDED_AS_GUEST = "recorded_as_guest"
        private const val K_RECORD_EVENT = "record_before_signup_sent"
        private const val K_ASKED_AT_SUMMARY = "asked_at_summary"
        private const val K_SIGNUP_EVENT = "signup_after_recording_sent"
        private const val K_SUMMARY_EVENT = "first_summary_after_signup_sent"
    }
}

/** Process-wide handle; a no-op until [init]. Never throws. */
object GuestFlow {
    @Volatile private var tracker: GuestFlowTracker? = null

    fun init(context: Context) {
        if (tracker != null) return
        tracker = GuestFlowTracker(
            context.applicationContext.getSharedPreferences(GuestFlowTracker.PREFS_NAME, Context.MODE_PRIVATE),
            firebase = { name, params -> FirebaseActivationSink.log(name, params) },
            server = { name, props -> RecordSteps.track(name, *props) },
        )
    }

    fun track(block: GuestFlowTracker.() -> Unit) {
        try { tracker?.block() } catch (_: Exception) { }
    }
}
