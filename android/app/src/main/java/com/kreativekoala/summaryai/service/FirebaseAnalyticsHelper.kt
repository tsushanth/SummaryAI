package com.kreativekoala.summaryai.service

import android.content.Context
import android.os.Bundle
import android.util.Log
import com.google.firebase.analytics.FirebaseAnalytics
import com.google.firebase.analytics.ktx.analytics
import com.google.firebase.ktx.Firebase
import com.kreativekoala.crosspromokit.analytics.CrossPromoEvent

object FirebaseAnalyticsHelper {
    private const val TAG = "FirebaseAnalytics"

    private var firebaseAnalytics: FirebaseAnalytics? = null
    private var isInitialized = false

    fun initialize(context: Context) {
        try {
            firebaseAnalytics = Firebase.analytics
            isInitialized = true
            Log.d(TAG, "Firebase Analytics initialized")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize Firebase Analytics: ${e.message}")
        }
        // Robot filtering (owner 2026-12-25): GA4 user properties (names <= 24 chars, values <= 36).
        try {
            val t = com.kreativekoala.ratingkit.DeviceTags.get(context)
            setUserProperty("robot_suspect", t.robotSuspect.toString())
            setUserProperty("robot_reason", t.robotReason ?: "none")
            setUserProperty("prtest", t.prtest.toString())
            setUserProperty("installer", (t.installer ?: "none").take(36))
        } catch (_: Throwable) {}
    }

    fun setUserId(userId: String?) {
        firebaseAnalytics?.setUserId(userId)
    }

    fun setUserProperty(name: String, value: String?) {
        firebaseAnalytics?.setUserProperty(name, value)
    }

    // Standard Events

    fun logAppOpen() {
        logEvent(FirebaseAnalytics.Event.APP_OPEN)
    }

    fun logScreenView(screenName: String, screenClass: String? = null) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.SCREEN_NAME, screenName)
            screenClass?.let { putString(FirebaseAnalytics.Param.SCREEN_CLASS, it) }
        }
        logEvent(FirebaseAnalytics.Event.SCREEN_VIEW, params)
    }

    fun logSignUp(method: String) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.METHOD, method)
        }
        logEvent(FirebaseAnalytics.Event.SIGN_UP, params)
    }

    fun logLogin(method: String) {
        val params = Bundle().apply {
            putString(FirebaseAnalytics.Param.METHOD, method)
        }
        logEvent(FirebaseAnalytics.Event.LOGIN, params)
    }

    // Onboarding Events

    fun logOnboardingStarted() {
        logEvent("onboarding_started")
    }

    fun logOnboardingCompleted() {
        logEvent("onboarding_completed")
    }

    fun logOnboardingSkipped(atPage: Int) {
        val params = Bundle().apply {
            putInt("at_page", atPage)
        }
        logEvent("onboarding_skipped", params)
    }

    // Subscription Events

    fun logPaywallViewed(source: String? = null) {
        val params = Bundle().apply {
            source?.let { putString("source", it) }
        }
        logEvent("paywall_viewed", params)
    }

    fun logSubscriptionStarted(productId: String, isTrial: Boolean = false) {
        val params = Bundle().apply {
            putString("product_id", productId)
            putBoolean("is_trial", isTrial)
        }
        logEvent("subscription_started", params)
    }

    fun logPurchaseCompleted(productId: String, revenue: Double? = null) {
        val params = Bundle().apply {
            putString("product_id", productId)
            revenue?.let { putDouble(FirebaseAnalytics.Param.VALUE, it) }
            putString(FirebaseAnalytics.Param.CURRENCY, "USD")
        }
        logEvent(FirebaseAnalytics.Event.PURCHASE, params)
    }

    // Recording Events

    fun logRecordingStarted(recordingType: String? = null) {
        val params = Bundle().apply {
            recordingType?.let { putString("recording_type", it) }
        }
        logEvent("recording_started", params)
    }

    fun logRecordingCompleted(durationSeconds: Long? = null) {
        val params = Bundle().apply {
            durationSeconds?.let { putLong("duration_seconds", it) }
        }
        logEvent("recording_completed", params)
    }

    fun logRecordingUploaded() {
        logEvent("recording_uploaded")
    }

    // AI Processing Events

    fun logTranscriptionCompleted() {
        logEvent("transcription_completed")
    }

    fun logSummaryGenerated() {
        logEvent("summary_generated")
    }

    fun logQAUsed() {
        logEvent("qa_feature_used")
    }

    // Meeting Events

    fun logMeetingJoined() {
        logEvent("meeting_joined")
    }

    fun logCalendarConnected() {
        logEvent("calendar_connected")
    }

    fun logPhoneCallMade() {
        logEvent("phone_call_made")
    }

    // Engagement Events

    fun logRecordingShared() {
        logEvent("recording_shared")
    }

    fun logRecordingFavorited() {
        logEvent("recording_favorited")
    }

    fun logSearchPerformed() {
        logEvent("search_performed")
    }

    /**
     * A tap on a "More from us" row (CrossPromoKit). [params] come from CrossPromoEvent.params: the tapped app's package
     * name, a placement code and this app's id. Nothing personal.
     */
    fun logCrossPromoTap(params: Map<String, String>) {
        logEvent(CrossPromoEvent.NAME, Bundle().apply { params.forEach { (k, v) -> putString(k, v) } })
    }

    /** Generic scalar-param event (used by the activation funnel). Unsupported value types are dropped. */
    fun logCustom(name: String, params: Map<String, Any>) {
        val bundle = Bundle()
        params.forEach { (k, v) ->
            when (v) {
                is String -> bundle.putString(k, v)
                is Int -> bundle.putLong(k, v.toLong())
                is Long -> bundle.putLong(k, v)
                is Boolean -> bundle.putLong(k, if (v) 1L else 0L) // Firebase has no boolean param type
            }
        }
        logEvent(name, bundle)
    }

    // Core Logging

    private fun logEvent(eventName: String, params: Bundle? = null) {
        if (!isInitialized) {
            Log.w(TAG, "Firebase Analytics not initialized, skipping event: $eventName")
            return
        }
        try {
            firebaseAnalytics?.logEvent(eventName, params)
            Log.d(TAG, "Logged event: $eventName")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to log event $eventName: ${e.message}")
        }
    }
}
