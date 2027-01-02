package com.kreativekoala.summaryai

import android.app.Application
import com.kreativekoala.summaryai.service.FacebookSDKHelper
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper
import com.kreativekoala.summaryai.service.TikTokHelper
import com.kreativekoala.summaryai.service.activation.ActivationBootstrap
import com.kreativekoala.paywallkit.manager.ExperimentManager
import com.kreativekoala.paywallkit.manager.PaywallManager
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import com.kreativekoala.summaryai.service.review.EnjoyPrompt
import com.kreativekoala.summaryai.service.review.ReviewAsk
import com.kreativekoala.summaryai.util.preserveFrameworkAppLocales
import dagger.hilt.android.HiltAndroidApp

/**
 * Main Application class for Meeting Mind
 */
@HiltAndroidApp
class MeetingMindApplication : Application() {

    override fun onCreate() {
        super.onCreate()
        // Every start below runs on the main thread: put a startup.mark before each one, so a launch ANR names its step.
        val startup = StartupSteps()
        startup.watch { slow ->
            FailureReporter.failure("app_start_slow", message = "app_start_slow:${slow.step}", context = mapOf(
                "step" to slow.step, "step_ms" to "${slow.stepMs}", "total_ms" to "${slow.totalMs}", "steps_done" to slow.finished,
            ))
        }
        // Device facts on every UserSignalKit answer and counter (robot filtering, owner 2026-12-25). Evaluated on the sender's thread.
        com.kreativekoala.usersignal.WireExtras.supplier = { com.kreativekoala.ratingkit.DeviceTags.fields(this) }
        // Before any activity: keep a language chosen in system Settings before the first launch (AppCompat would wipe it).
        startup.mark("app_locales")
        preserveFrameworkAppLocales(this)
        startup.mark("failure_reporter")
        FailureReporter.init(this, "meetingmind", "afr_a60112f598c3f7206a8ecb8866dc22c3", BuildConfig.VERSION_NAME)
        // Report the previous run's native crash (abort message, thread), which the Java crash handler cannot see. Background thread.
        NativeExitReporter.reportPrevious(this)

        // Initialize PaywallKit experiment manager
        startup.mark("experiments")
        ExperimentManager.init(this)
        startup.mark("promo_codes")
        PromoCodeManager.init(this)
        // Restore captured user email so subsequent paywall events auto-attach it.
        startup.mark("paywall_email")
        PaywallManager.restoreUserEmail(this)

        // Initialize Firebase Analytics for Google Ads conversion tracking
        startup.mark("firebase")
        FirebaseAnalyticsHelper.initialize(this)

        // Activation funnel events + Play install referrer (first open only).
        startup.mark("activation")
        ActivationBootstrap.init(this)

        // Initialize TikTok Events SDK for install attribution
        startup.mark("tiktok")
        TikTokHelper.initialize(this)

        // Initialize Facebook SDK for Meta Ads attribution
        startup.mark("facebook")
        FacebookSDKHelper.initialize(this)

        // Play In-App Review (RatingKit): when it asks is decided in ReviewAsk
        startup.mark("review_ask")
        ReviewAsk.init(this)

        // In-app updates (RatingKit-Android :update): Play's update dialog at a calm moment (a new summary seen, then back on the
        // recordings list), behind the remote flag kreativekoala.llc/app-flags/<pkg>.json (missing = off), and the "Update
        // available / What's new" card from the per-app changelog feed (:whatsnew, started here). InAppUpdate owns WhatsNew's
        // listener; whatsnew_* and update_prompt_shown, ... (version codes and surface only) go to Firebase Analytics.
        startup.mark("in_app_update")
        com.kreativekoala.update.InAppUpdate.init(this, com.kreativekoala.update.InAppUpdate.Config(
            whatsNewConfig = com.kreativekoala.whatsnew.WhatsNew.Config(notificationSmallIcon = R.drawable.ic_launcher_foreground),
            whatsNewListener = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
            analytics = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
        ))

        // "Enjoying Meeting Mind?" (RatingKit-Android :enjoy): feedback only, never decides whether Play's review card shows.
        // Answers go to kreativekoala.llc/api/feedback (HttpSink: package, version, locale, answer, optional text, placement).
        startup.mark("enjoy")
        com.kreativekoala.enjoy.Enjoy.init(
            this,
            com.kreativekoala.enjoy.Enjoy.Config(appName = getString(R.string.app_name), sink = com.kreativekoala.enjoy.HttpSink())
        )
        // What the person just did (feedback/Trail.kt: action ids, outcomes, codes, timings; never content) rides on
        // enjoy_prompt_shown / enjoy_yes / enjoy_no and the /api/feedback answer, with install_hash (owner 2026-12-29).
        startup.mark("session_trail")
        com.kreativekoala.enjoy.SessionTrail.init(this)
        com.kreativekoala.enjoy.Enjoy.setContextProvider { com.kreativekoala.summaryai.feedback.Trail.context() }
        // The ONE Enjoy listener (a second setEventListener call would replace it): Firebase Analytics plus the id-free
        // daily counters (feedback/RatingCounters.kt, app_lifecycle.prompt_counters).
        startup.mark("rating_counters")
        com.kreativekoala.summaryai.feedback.RatingCounters.init(this)
        com.kreativekoala.enjoy.Enjoy.setEventListener { name, params ->
            FirebaseAnalyticsHelper.logCustom(name, EnjoyPrompt.analyticsParams(params))
            com.kreativekoala.summaryai.feedback.RatingCounters.onEnjoy(name, params)
        }
        // Fix notices (RatingKit-Android :notices): "we're fixing a problem you ran into" / "it's fixed", from the fix harness via the
        // failure-reporter Worker. Inert until the Worker serves notices. Ids are hashed on the phone: the account ref the
        // FailureReporter gets as user_ref (TokenManager user_id).
        startup.mark("notices")
        com.kreativekoala.notices.Notices.init(this, com.kreativekoala.notices.Notices.Config(
            appId = "meetingmind",
            ids = { listOf(com.kreativekoala.summaryai.data.local.SecurePrefs.get(this).getString(com.kreativekoala.summaryai.data.local.TokenManager.KEY_USER_ID, null)) },
            analytics = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
        ))

        // The channel the meeting-bot pushes arrive on (push/BotPushNotifications.kt).
        startup.mark("push_channel")
        com.kreativekoala.summaryai.push.BotPushNotifications.ensureChannel(this)
        android.util.Log.i("StartupSteps", startup.finish())
    }
}
