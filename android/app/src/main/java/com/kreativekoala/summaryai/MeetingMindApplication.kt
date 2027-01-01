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
        // Device facts on every UserSignalKit answer and counter (robot filtering, owner 2026-12-25). Evaluated on the sender's thread.
        com.kreativekoala.usersignal.WireExtras.supplier = { com.kreativekoala.ratingkit.DeviceTags.fields(this) }
        // Before any activity: keep a language chosen in system Settings before the first launch (AppCompat would wipe it).
        preserveFrameworkAppLocales(this)
        FailureReporter.init(this, "meetingmind", "afr_a60112f598c3f7206a8ecb8866dc22c3", BuildConfig.VERSION_NAME)

        // Initialize PaywallKit experiment manager
        ExperimentManager.init(this)
        PromoCodeManager.init(this)
        // Restore captured user email so subsequent paywall events auto-attach it.
        PaywallManager.restoreUserEmail(this)

        // Initialize Firebase Analytics for Google Ads conversion tracking
        FirebaseAnalyticsHelper.initialize(this)

        // Activation funnel events + Play install referrer (first open only).
        ActivationBootstrap.init(this)

        // Initialize TikTok Events SDK for install attribution
        TikTokHelper.initialize(this)

        // Initialize Facebook SDK for Meta Ads attribution
        FacebookSDKHelper.initialize(this)

        // Play In-App Review (RatingKit): when it asks is decided in ReviewAsk
        ReviewAsk.init(this)

        // In-app updates (RatingKit-Android :update): Play's update dialog at a calm moment (a new summary seen, then back on the
        // recordings list), behind the remote flag kreativekoala.llc/app-flags/<pkg>.json (missing = off), and the "Update
        // available / What's new" card from the per-app changelog feed (:whatsnew, started here). InAppUpdate owns WhatsNew's
        // listener; whatsnew_* and update_prompt_shown, ... (version codes and surface only) go to Firebase Analytics.
        com.kreativekoala.update.InAppUpdate.init(this, com.kreativekoala.update.InAppUpdate.Config(
            whatsNewConfig = com.kreativekoala.whatsnew.WhatsNew.Config(notificationSmallIcon = R.drawable.ic_launcher_foreground),
            whatsNewListener = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
            analytics = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
        ))

        // "Enjoying Meeting Mind?" (RatingKit-Android :enjoy): feedback only, never decides whether Play's review card shows.
        // Answers go to kreativekoala.llc/api/feedback (HttpSink: package, version, locale, answer, optional text, placement).
        com.kreativekoala.enjoy.Enjoy.init(
            this,
            com.kreativekoala.enjoy.Enjoy.Config(appName = getString(R.string.app_name), sink = com.kreativekoala.enjoy.HttpSink())
        )
        // What the person just did (feedback/Trail.kt: action ids, outcomes, codes, timings; never content) rides on
        // enjoy_prompt_shown / enjoy_yes / enjoy_no and the /api/feedback answer, with install_hash (owner 2026-12-29).
        com.kreativekoala.enjoy.SessionTrail.init(this)
        com.kreativekoala.enjoy.Enjoy.setContextProvider { com.kreativekoala.summaryai.feedback.Trail.context() }
        // The ONE Enjoy listener (a second setEventListener call would replace it): Firebase Analytics plus the id-free
        // daily counters (feedback/RatingCounters.kt, app_lifecycle.prompt_counters).
        com.kreativekoala.summaryai.feedback.RatingCounters.init(this)
        com.kreativekoala.enjoy.Enjoy.setEventListener { name, params ->
            FirebaseAnalyticsHelper.logCustom(name, EnjoyPrompt.analyticsParams(params))
            com.kreativekoala.summaryai.feedback.RatingCounters.onEnjoy(name, params)
        }
        // Fix notices (RatingKit-Android :notices): "we're fixing a problem you ran into" / "it's fixed", from the fix harness via the
        // failure-reporter Worker. Inert until the Worker serves notices. Ids are hashed on the phone: the account ref the
        // FailureReporter gets as user_ref (TokenManager user_id).
        com.kreativekoala.notices.Notices.init(this, com.kreativekoala.notices.Notices.Config(
            appId = "meetingmind",
            ids = { listOf(com.kreativekoala.summaryai.data.local.SecurePrefs.get(this).getString(com.kreativekoala.summaryai.data.local.TokenManager.KEY_USER_ID, null)) },
            analytics = { name, params -> FirebaseAnalyticsHelper.logCustom(name, params) },
        ))

        // The channel the meeting-bot pushes arrive on (push/BotPushNotifications.kt).
        com.kreativekoala.summaryai.push.BotPushNotifications.ensureChannel(this)
    }
}
