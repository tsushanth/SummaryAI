package com.kreativekoala.summaryai

import android.os.Bundle
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import com.kreativekoala.summaryai.data.preferences.ThemeMode
import com.kreativekoala.summaryai.data.preferences.ThemePreferences
import com.kreativekoala.summaryai.service.AuthService
import com.kreativekoala.summaryai.service.BillingManager
import com.kreativekoala.summaryai.ui.calendar.CalendarReturnStore
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.ui.onboarding.FirstRunRouting
import com.kreativekoala.summaryai.ui.onboarding.FirstRunState
import com.kreativekoala.summaryai.ui.navigation.MeetingMindNavGraph
import com.kreativekoala.summaryai.ui.theme.MeetingMindTheme
import com.kreativekoala.ratingkit.RatingKit
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.launch
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : AppCompatActivity() {

    @Inject lateinit var authService: AuthService
    @Inject lateinit var themePreferences: ThemePreferences
    @Inject lateinit var billingManager: BillingManager
    @Inject lateinit var firstRunState: FirstRunState
    @Inject lateinit var sampleMeetingStore: SampleMeetingStore
    @Inject lateinit var phoneAvailability: com.kreativekoala.summaryai.service.PhoneAvailability
    @Inject lateinit var calendarReturnStore: CalendarReturnStore
    @Inject lateinit var pushTokenRegistrar: com.kreativekoala.summaryai.push.PushTokenRegistrar
    @Inject lateinit var botPlanOfferRequests: com.kreativekoala.summaryai.push.BotPlanOfferRequests
    @Inject lateinit var botEvents: com.kreativekoala.summaryai.data.repository.BotAllowanceSource
    @Inject lateinit var sharedMeetingLinkStore: com.kreativekoala.summaryai.ui.meetings.SharedMeetingLinkStore

    private var startRecordingRequested by mutableStateOf(false)
    /** Set by a tap on a meeting-bot notification: the recording to open, consumed once. */
    private var openRecordingId by mutableStateOf<String?>(null)
    private var resumes by mutableStateOf(0)
    /** Set by a tap on a bot-allowance notification: open the Join Meeting screen with the bot plan offer, consumed once. */
    private var openBotPlanRequested by mutableStateOf(false)

    companion object {
        /** Sent by the quick-settings tile and the home-screen widget. */
        const val ACTION_START_RECORDING = "com.kreativekoala.summaryai.action.START_RECORDING"
        /** Sent by [ShareMeetingLinkActivity]: open Join Meeting with the shared link filled in. */
        const val ACTION_JOIN_SHARED_LINK = "com.kreativekoala.summaryai.action.JOIN_SHARED_LINK"
        const val EXTRA_SHARED_TEXT = "com.kreativekoala.summaryai.extra.SHARED_TEXT"
    }

    /** A meeting link shared into the app: Join Meeting opens with it filled in (never joins on its own). */
    private fun offerSharedLink(intent: android.content.Intent?) {
        if (intent?.action == ACTION_JOIN_SHARED_LINK) {
            sharedMeetingLinkStore.offer(intent.getStringExtra(EXTRA_SHARED_TEXT))
        }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // singleTop: links and tile/widget taps now arrive here instead of a second instance.
        PromoCodeManager.handleIntent(intent)
        // The browser coming back from a calendar sign-in, connected or not.
        calendarReturnStore.offer(intent.dataString)
        if (intent.action == ACTION_START_RECORDING) startRecordingRequested = true
        offerSharedLink(intent)
        // An audio or video file shared from another app: the Record screen uploads it (service/FileImport.kt).
        if (com.kreativekoala.summaryai.service.SharedFileInbox.offer(intent)) startRecordingRequested = true
        intent.getStringExtra(com.kreativekoala.summaryai.push.BotPushNotifications.EXTRA_OPEN_RECORDING)?.let { openRecordingId = it }
        com.kreativekoala.summaryai.push.SummaryPushNotifications.onLaunchIntent(this, intent)
        handleBotPlanIntent(intent)
    }

    /** A tap on a bot-allowance notification (its body or its Upgrade button): count it and ask for the bot plan offer. */
    private fun handleBotPlanIntent(intent: android.content.Intent?) {
        val push = com.kreativekoala.summaryai.push.BotPushNotifications
        val kind = intent?.getStringExtra(push.EXTRA_OPEN_BOT_PLAN) ?: return
        intent.removeExtra(push.EXTRA_OPEN_BOT_PLAN)
        val via = intent.getStringExtra(push.EXTRA_BOT_PLAN_VIA) ?: push.VIA_BODY
        val id = intent.getIntExtra(push.EXTRA_NOTIFICATION_ID, 0)
        if (id != 0) androidx.core.app.NotificationManagerCompat.from(this).cancel(id)
        botEvents.track("bot_plan_step", "push_tapped", mapOf("kind" to kind, "via" to via))
        botPlanOfferRequests.request(kind)
        openBotPlanRequested = true
    }

    override fun onResume() {
        super.onResume()
        resumes++
        com.kreativekoala.summaryai.feedback.ExitFeedback.onVisible(this, true)
        // Show Play billing in-app messages (subscription management, lapsed sub recovery)
        billingManager.showInAppMessages(this)
    }

    override fun onPause() {
        com.kreativekoala.summaryai.feedback.ExitFeedback.onVisible(this, false)
        super.onPause()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PromoCodeManager.handleIntent(intent)
        // Only on a real start: a recreated activity still carries the intent whose message was already shown.
        if (savedInstanceState == null) calendarReturnStore.offer(intent?.dataString)
        if (intent?.action == ACTION_START_RECORDING) startRecordingRequested = true
        if (savedInstanceState == null) {
            offerSharedLink(intent)
            if (com.kreativekoala.summaryai.service.SharedFileInbox.offer(intent)) startRecordingRequested = true
            intent?.getStringExtra(com.kreativekoala.summaryai.push.BotPushNotifications.EXTRA_OPEN_RECORDING)?.let { openRecordingId = it }
            com.kreativekoala.summaryai.push.SummaryPushNotifications.onLaunchIntent(this, intent)
            handleBotPlanIntent(intent)
        }
        enableEdgeToEdge()

        // RatingKit records the first open. It never asks here: see ReviewAsk.
        RatingKit.trackAppOpen(this)
        // Exit and check-in questions: "What kept you away?" after 14+ days away (asked once, dismissible).
        if (savedInstanceState == null) com.kreativekoala.summaryai.feedback.ExitFeedback.onColdStart(this)

        // Initialize billing (connects to Play Billing, loads products, checks existing purchases)
        billingManager.initialize()

        setContent {
            val themeMode by themePreferences.themeMode.collectAsState(initial = ThemeMode.LIGHT)
            val isDarkTheme = when (themeMode) {
                ThemeMode.LIGHT -> false
                ThemeMode.DARK -> true
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
            }

            MeetingMindTheme(darkTheme = isDarkTheme) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    // The exit / check-in question, if one is pending (a dialog window, so it sits above any screen).
                    com.kreativekoala.summaryai.feedback.ExitFeedbackHost()
                    val authState by authService.authState.collectAsState()

                    if (authState.isLoading) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(MaterialTheme.colorScheme.background),
                            contentAlignment = Alignment.Center
                        ) {
                            CircularProgressIndicator()
                        }
                    } else {
                        val phoneEnabled by phoneAvailability.enabled.collectAsState()
                        val account = authState.user?.id?.takeIf { authState.isAuthenticated }
                        // Asked again every time the app comes to the front, so switching the feature needs no restart.
                        LaunchedEffect(account, resumes) { phoneAvailability.refresh(account) }
                        // This device's push token, so the meeting bot can say when it waits to be let in.
                        LaunchedEffect(account) { if (account != null) pushTokenRegistrar.register() }

                        val calendarReturn by calendarReturnStore.pending.collectAsState()
                        val sharedLink by sharedMeetingLinkStore.pending.collectAsState()

                        MeetingMindNavGraph(
                            calendarReturnPending = calendarReturn != null,
                            sharedLinkPending = sharedLink != null,
                            phoneEnabled = phoneEnabled,
                            isAuthenticated = authState.isAuthenticated,
                            hasCompletedOnboarding = authState.hasCompletedOnboarding,
                            emailMissing = FirstRunRouting.emailMissing(authState.user?.email),
                            onFirstRunStarted = {
                                // Order matters: the Record screen reads these as soon as onboarding flips to done.
                                firstRunState.begin()
                                sampleMeetingStore.seed()
                                lifecycleScope.launch { authService.setOnboardingCompleted() }
                            },
                            onGuestStarted = {
                                // Record-first: first-run prompt and the local sample; onboarding stays not done.
                                firstRunState.begin()
                                sampleMeetingStore.seed()
                            },
                            startRecordingRequested = startRecordingRequested,
                            onStartRecordingHandled = { startRecordingRequested = false },
                            openRecordingId = openRecordingId,
                            onOpenRecordingHandled = { openRecordingId = null },
                            openBotPlanRequested = openBotPlanRequested,
                            onOpenBotPlanHandled = { openBotPlanRequested = false }
                        )
                    }
                }
            }
        }
    }
}
