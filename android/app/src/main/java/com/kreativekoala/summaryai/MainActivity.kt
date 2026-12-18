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
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.lifecycleScope
import com.kreativekoala.summaryai.data.preferences.ThemeMode
import com.kreativekoala.summaryai.data.preferences.ThemePreferences
import com.kreativekoala.summaryai.service.AuthService
import com.kreativekoala.summaryai.service.AudioRecordingService
import com.kreativekoala.summaryai.service.BillingManager
import com.kreativekoala.summaryai.service.VoipCallState
import com.kreativekoala.summaryai.service.VoipService
import com.kreativekoala.summaryai.service.LiveSpeechRecognizer
import com.kreativekoala.summaryai.ui.coaching.ActiveCoachingSession
import com.kreativekoala.summaryai.ui.coaching.CoachingPhase
import com.kreativekoala.summaryai.update.InAppUpdateManager
import com.kreativekoala.summaryai.update.UpdateInterruptGuard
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
    @Inject lateinit var liveSpeechRecognizer: LiveSpeechRecognizer
    @Inject lateinit var coachingSession: ActiveCoachingSession
    @Inject lateinit var voipService: VoipService

    // Play in-app update (flexible). The "Update ready" banner is shown by the compose tree below.
    private var updateManager: InAppUpdateManager? = null
    private var updateReadyVisible by mutableStateOf(false)
    @Volatile private var currentRoute: String? = null

    private var startRecordingRequested by mutableStateOf(false)
    private var resumes by mutableStateOf(0)

    companion object {
        /** Sent by the quick-settings tile and the home-screen widget. */
        const val ACTION_START_RECORDING = "com.kreativekoala.summaryai.action.START_RECORDING"
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // singleTop: links and tile/widget taps now arrive here instead of a second instance.
        PromoCodeManager.handleIntent(intent)
        // The browser coming back from a calendar sign-in, connected or not.
        calendarReturnStore.offer(intent.dataString)
        if (intent.action == ACTION_START_RECORDING) startRecordingRequested = true
    }

    override fun onResume() {
        super.onResume()
        resumes++
        // Show Play billing in-app messages (subscription management, lapsed sub recovery)
        billingManager.showInAppMessages(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PromoCodeManager.handleIntent(intent)
        // Only on a real start: a recreated activity still carries the intent whose message was already shown.
        if (savedInstanceState == null) calendarReturnStore.offer(intent?.dataString)
        if (intent?.action == ACTION_START_RECORDING) startRecordingRequested = true
        enableEdgeToEdge()

        // Offer the Play in-app update. Never throws: see InAppUpdateManager.
        runCatching {
            updateManager = InAppUpdateManager(
                activity = this,
                canInterrupt = ::canInterruptForUpdate,
                onUpdateReady = { updateReadyVisible = true },
            ).also { lifecycle.addObserver(it) }
        }.onFailure { android.util.Log.w("InAppUpdate", "Setup failed: ${it.message}") }

        // RatingKit records the first open. It never asks here: see ReviewAsk.
        RatingKit.trackAppOpen(this)

        // Initialize billing (connects to Play Billing, loads products, checks existing purchases)
        billingManager.initialize()

        setContent {
            val updateSnackbar = remember { SnackbarHostState() }
            val updateReadyText = stringResource(R.string.update_ready)
            val updateRestartText = stringResource(R.string.update_restart)
            LaunchedEffect(updateReadyVisible) {
                if (!updateReadyVisible) return@LaunchedEffect
                val result = updateSnackbar.showSnackbar(
                    message = updateReadyText,
                    actionLabel = updateRestartText,
                    duration = SnackbarDuration.Indefinite,
                )
                updateReadyVisible = false
                // Declined or dismissed: Play still installs it later; the next resume offers the restart again.
                if (result == SnackbarResult.ActionPerformed) updateManager?.completeUpdate()
            }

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

                        val calendarReturn by calendarReturnStore.pending.collectAsState()

                        MeetingMindNavGraph(
                            calendarReturnPending = calendarReturn != null,
                            snackbarHostState = updateSnackbar,
                            onRouteChanged = { currentRoute = it },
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
                            startRecordingRequested = startRecordingRequested,
                            onStartRecordingHandled = { startRecordingRequested = false }
                        )
                    }
                }
            }
        }
    }

    /** False while an update prompt, or a restart to finish one, would cut something off (see [UpdateInterruptGuard]). */
    private fun canInterruptForUpdate(): Boolean = runCatching {
        val auth = authService.authState.value
        UpdateInterruptGuard.canInterrupt(
            recording = AudioRecordingService.busyFiles.recording != null,
            liveCaptions = liveSpeechRecognizer.isRunning.value,
            coachingActive = coachingSession.state.value.phase in setOf(
                CoachingPhase.STARTING, CoachingPhase.LIVE, CoachingPhase.RECONNECTING
            ),
            callActive = voipService.callState.value.let { it is VoipCallState.Connecting || it is VoipCallState.Connected },
            authLoading = auth.isLoading,
            signedIn = auth.isAuthenticated,
            onboardingDone = auth.hasCompletedOnboarding,
            firstRunActive = firstRunState.active,
            route = currentRoute,
        )
    }.getOrDefault(false)
}
