package com.kreativekoala.summaryai.ui.navigation

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.VideoCall
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.VideoCall
import androidx.compose.material3.Icon
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.summaryai.R
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument

import com.kreativekoala.summaryai.ui.auth.AuthScreen
import com.kreativekoala.summaryai.ui.calendar.CalendarIntegrationScreen
import com.kreativekoala.summaryai.ui.integrations.IntegrationsScreen
import com.kreativekoala.summaryai.ui.meetings.JoinMeetingScreen
import com.kreativekoala.summaryai.ui.meetings.MeetingsScreen
import com.kreativekoala.summaryai.ui.onboarding.FirstRunRouting
import com.kreativekoala.summaryai.ui.onboarding.OnboardingScreen
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.service.activation.Activation
import com.kreativekoala.summaryai.ui.phone.PhoneScreen
import com.kreativekoala.summaryai.ui.recording.RecordingScreen
import com.kreativekoala.summaryai.ui.livecaption.LiveCaptionScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingDetailScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingsListScreen
import com.kreativekoala.summaryai.ui.search.SearchScreen
import com.kreativekoala.summaryai.ui.settings.SettingsScreen
import com.kreativekoala.summaryai.ui.todos.TodosScreen

// CompositionLocal to communicate tab re-selection for scroll-to-top behavior
val LocalTabReselection = compositionLocalOf { TabReselectionState() }

class TabReselectionState {
    private val _reselectionCounter = mutableIntStateOf(0)
    val reselectionCounter: Int get() = _reselectionCounter.intValue

    fun onTabReselected() {
        _reselectionCounter.intValue++
    }
}

// Navigation routes
/** Set on Record's back-stack entry by the guest summary screen's "Record again": show the record button, not the saved recording. */
private const val GUEST_RECORD_AGAIN = "guest_record_again"
private const val AUTH_START_SIGN_UP = "auth_start_sign_up"

sealed class Screen(val route: String) {
    object Auth : Screen("auth")
    object Onboarding : Screen("onboarding")
    object Recordings : Screen("recordings")
    object RecordingDetail : Screen("recordings/{recordingId}") {
        fun createRoute(recordingId: String) = "recordings/$recordingId"
    }
    object Recording : Screen("recording")
    object LiveCaption : Screen("live_caption")
    object Todos : Screen("todos")
    object Meetings : Screen("meetings")
    object JoinMeeting : Screen("meetings/join")
    object CalendarIntegration : Screen("calendar")
    object Integrations : Screen("integrations")
    object Search : Screen("search")
    object AskAllMeetings : Screen("ask_all_meetings")
    object Phone : Screen("phone")
    object Settings : Screen("settings")
    /** Guest first summary (no account yet): notice, upload, summary, "Create an account to keep it". */
    object GuestSummary : Screen("guest_summary")
}

// Bottom navigation items
sealed class NavIcon {
    data class Vector(val selected: ImageVector, val unselected: ImageVector) : NavIcon()
    data class Resource(val resId: Int) : NavIcon()
}

data class BottomNavItem(
    val screen: Screen,
    @StringRes val titleRes: Int,
    val icon: NavIcon
)

/** The Phone tab exists only while the server says this account has phone calls (service/PhoneAvailability). */
fun bottomNavItems(phoneEnabled: Boolean): List<BottomNavItem> = listOfNotNull(
    BottomNavItem(
        screen = Screen.Recordings,
        titleRes = R.string.recordings,
        icon = NavIcon.Resource(R.drawable.ic_recordings)
    ),
    BottomNavItem(
        screen = Screen.Meetings,
        titleRes = R.string.calendar,
        icon = NavIcon.Vector(Icons.Filled.CalendarMonth, Icons.Outlined.CalendarMonth)
    ),
    BottomNavItem(
        screen = Screen.Recording,
        titleRes = R.string.record,
        icon = NavIcon.Vector(Icons.Filled.Mic, Icons.Outlined.Mic)
    ),
    BottomNavItem(
        screen = Screen.Phone,
        titleRes = R.string.phone,
        icon = NavIcon.Vector(Icons.Filled.Phone, Icons.Outlined.Phone)
    ).takeIf { phoneEnabled },
    BottomNavItem(
        screen = Screen.Settings,
        titleRes = R.string.settings,
        icon = NavIcon.Resource(R.drawable.ic_settings)
    )
)

@Composable
fun MeetingMindNavGraph(
    isAuthenticated: Boolean,
    hasCompletedOnboarding: Boolean,
    // True only when the signed-in account has no email at all (then, and only then, ask for it).
    emailMissing: Boolean = false,
    // Called once when a brand-new signed-in user lands on Record: seeds the sample, marks onboarding done.
    onFirstRunStarted: () -> Unit = {},
    // Called when a fresh install with no account lands on Record (record-first): first-run prompt and sample, but
    // onboarding stays not done so the next start still opens on Record.
    onGuestStarted: () -> Unit = {},
    // Set by the quick-settings tile / home-screen widget; consumed once.
    startRecordingRequested: Boolean = false,
    onStartRecordingHandled: () -> Unit = {},
    // A tap on a meeting-bot notification: open that recording once signed in; consumed once.
    openRecordingId: String? = null,
    onOpenRecordingHandled: () -> Unit = {},
    // A tap on a bot-allowance notification: open Join Meeting, whose bot plan section opens the offer; consumed once.
    openBotPlanRequested: Boolean = false,
    onOpenBotPlanHandled: () -> Unit = {},
    phoneEnabled: Boolean = false,
    // A calendar sign-in just came back from the browser; the calendar screen shows how it went.
    calendarReturnPending: Boolean = false,
    // A meeting link was shared into the app; Join Meeting opens and fills it in.
    sharedLinkPending: Boolean = false,
    navController: NavHostController = rememberNavController()
) {
    // Only compute startDestination once on initial composition.
    // Subsequent state changes are handled by the LaunchedEffect below.
    val startDestination = remember {
        FirstRunRouting.target(isAuthenticated, hasCompletedOnboarding, emailMissing)
    }

    // A brand-new user starts on Record (see FirstRunRouting); do the one-time first-run setup as they land there.
    LaunchedEffect(isAuthenticated, hasCompletedOnboarding, emailMissing) {
        if (FirstRunRouting.isFirstRun(isAuthenticated, hasCompletedOnboarding) && !emailMissing) {
            onFirstRunStarted()
        }
    }

    val latestEmailMissing by androidx.compose.runtime.rememberUpdatedState(emailMissing)
    val guest = FirstRunRouting.isGuest(isAuthenticated, hasCompletedOnboarding)
    LaunchedEffect(guest) { if (guest) onGuestStarted() }

    // Tile / widget shortcut: jump to the recording tab once signed in and onboarded.
    LaunchedEffect(startRecordingRequested, isAuthenticated, hasCompletedOnboarding) {
        if (startRecordingRequested && isAuthenticated && hasCompletedOnboarding) {
            navController.navigate(Screen.Recording.route)
            onStartRecordingHandled()
        }
    }

    // Navigate when auth state changes - must handle transition from unauthenticated to authenticated
    LaunchedEffect(isAuthenticated, hasCompletedOnboarding) {
        val targetRoute = FirstRunRouting.target(isAuthenticated, hasCompletedOnboarding, emailMissing)
        val currentRoute = navController.currentDestination?.route

        android.util.Log.i("NavGraph", "Auth state changed: isAuth=$isAuthenticated, hasOnboarding=$hasCompletedOnboarding, currentRoute=$currentRoute, targetRoute=$targetRoute")

        // First run: signed in but not onboarded. Skip the old slides and go straight to Record (or to the
        // email screen when the account has no email).
        if (isAuthenticated && !hasCompletedOnboarding && currentRoute == Screen.Auth.route) {
            navController.navigate(targetRoute) {
                popUpTo(Screen.Auth.route) { inclusive = true }
                // Record-first: Record is already under the sign-in screen; reuse it (and its saved recording).
                launchSingleTop = true
            }
        }
        // If authenticated and should be on recordings, navigate there from auth or onboarding
        else if (isAuthenticated && hasCompletedOnboarding) {
            if (currentRoute == Screen.Auth.route) {
                android.util.Log.i("NavGraph", "Navigating from auth to recordings")
                navController.navigate(Screen.Recordings.route) {
                    popUpTo(Screen.Auth.route) { inclusive = true }
                }
            } else if (currentRoute == Screen.Onboarding.route) {
                android.util.Log.i("NavGraph", "Navigating from onboarding to recordings")
                navController.navigate(Screen.Recordings.route) {
                    popUpTo(Screen.Onboarding.route) { inclusive = true }
                }
            }
        }
        // If not authenticated, navigate to auth (not for record-first guests: they stay on Record until "Get summary")
        else if (!isAuthenticated && hasCompletedOnboarding && currentRoute != Screen.Auth.route && currentRoute != null) {
            android.util.Log.i("NavGraph", "Navigating to auth (not authenticated)")
            navController.navigate(Screen.Auth.route) {
                popUpTo(0) { inclusive = true }
            }
        }
    }

    val navBackStackEntry by navController.currentBackStackEntryAsState()
    val currentDestination = navBackStackEntry?.destination

    // The NavHost below sets its graph only once the Scaffold lays it out; a link that starts the app arrives earlier.
    val graphReady = navBackStackEntry != null
    LaunchedEffect(calendarReturnPending, isAuthenticated, hasCompletedOnboarding, graphReady) {
        if (calendarReturnPending && graphReady && isAuthenticated && hasCompletedOnboarding) {
            navController.navigate(Screen.CalendarIntegration.route) { launchSingleTop = true }
        }
    }

    LaunchedEffect(sharedLinkPending, isAuthenticated, hasCompletedOnboarding, graphReady) {
        if (sharedLinkPending && graphReady && isAuthenticated && hasCompletedOnboarding) {
            navController.navigate(Screen.JoinMeeting.route) { launchSingleTop = true }
        }
    }

    LaunchedEffect(openRecordingId, isAuthenticated, hasCompletedOnboarding, graphReady) {
        val id = openRecordingId ?: return@LaunchedEffect
        if (graphReady && isAuthenticated && hasCompletedOnboarding) {
            navController.navigate(Screen.RecordingDetail.createRoute(id)) { launchSingleTop = true }
            onOpenRecordingHandled()
        }
    }

    LaunchedEffect(openBotPlanRequested, isAuthenticated, hasCompletedOnboarding, graphReady) {
        if (openBotPlanRequested && graphReady && isAuthenticated && hasCompletedOnboarding) {
            navController.navigate(Screen.JoinMeeting.route) { launchSingleTop = true }
            onOpenBotPlanHandled()
        }
    }

    // Activation funnel: leaving the first-run Record screen without ever tapping record counts as a skip.
    var previousRoute by remember { mutableStateOf<String?>(null) }
    val openedSample = navBackStackEntry?.arguments?.getString("recordingId") == SampleMeeting.ID
    LaunchedEffect(currentDestination?.route, openedSample) {
        val route = currentDestination?.route
        if (previousRoute == Screen.Recording.route && route != null && route != Screen.Recording.route) {
            val to = when {
                openedSample -> "sample"
                route == Screen.Recordings.route -> "list"
                else -> "other"
            }
            Activation.track { leftFirstRunPrompt(to) }
        }
        previousRoute = route
    }

    // State for handling tab re-selection (scroll-to-top behavior)
    val tabReselectionState = remember { TabReselectionState() }

    // Determine if we should show bottom nav
    val showBottomNav = isAuthenticated && hasCompletedOnboarding &&
            currentDestination?.route in listOf(
        Screen.Recordings.route,
        Screen.Meetings.route,
        Screen.Recording.route,
        Screen.Phone.route,
        Screen.Settings.route
    )

    CompositionLocalProvider(LocalTabReselection provides tabReselectionState) {
        Scaffold(
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            bottomBar = {
                if (showBottomNav) {
                    NavigationBar {
                        bottomNavItems(phoneEnabled).forEach { item ->
                            val selected = currentDestination?.hierarchy?.any {
                                it.route == item.screen.route
                            } == true

                            NavigationBarItem(
                                selected = selected,
                                onClick = {
                                    if (selected) {
                                        // Tab is already selected - trigger scroll-to-top
                                        tabReselectionState.onTabReselected()
                                    } else {
                                        navController.navigate(item.screen.route) {
                                            popUpTo(navController.graph.findStartDestination().id) {
                                                saveState = true
                                            }
                                            launchSingleTop = true
                                            restoreState = true
                                        }
                                    }
                                },
                                icon = {
                                    val title = stringResource(item.titleRes)
                                    when (val icon = item.icon) {
                                        is NavIcon.Vector -> Icon(
                                            imageVector = if (selected) icon.selected else icon.unselected,
                                            contentDescription = title
                                        )
                                        is NavIcon.Resource -> Icon(
                                            painter = painterResource(id = icon.resId),
                                            contentDescription = title,
                                            modifier = Modifier.size(24.dp)
                                        )
                                    }
                                },
                                label = { Text(stringResource(item.titleRes)) }
                            )
                        }
                    }
                }
            }
        ) { paddingValues ->
        // Screens with their own TopAppBar already inset for the status bar; padding it here
        // as well doubled the gap above every title. Only screens without a top bar need it.
        val needsStatusBarPadding = currentDestination?.route in setOf(
            Screen.Auth.route,
            Screen.Onboarding.route
        )
        NavHost(
            navController = navController,
            startDestination = startDestination,
            modifier = Modifier
                .padding(paddingValues)
                .consumeWindowInsets(paddingValues)
                .then(if (needsStatusBarPadding) Modifier.statusBarsPadding() else Modifier)
        ) {
            // Auth
            composable(Screen.Auth.route) { entry ->
                AuthScreen(
                    startInSignUp = entry.savedStateHandle.getStateFlow(AUTH_START_SIGN_UP, false).collectAsState().value,
                    onAuthSuccess = {
                        navController.navigate(
                            // Read at the moment of success: a record-first guest had no account (so no email) when this
                            // screen was composed, and a stale value would send them to the email screen.
                            FirstRunRouting.target(isAuthenticated = true, hasCompletedOnboarding, latestEmailMissing)
                        ) {
                            popUpTo(Screen.Auth.route) { inclusive = true }
                            launchSingleTop = true
                        }
                    }
                )
            }

            // Onboarding
            composable(Screen.Onboarding.route) {
                // Email-only screen: reached only for an account with no email on file.
                OnboardingScreen(
                    onComplete = {
                        onFirstRunStarted()
                        navController.navigate(Screen.Recording.route) {
                            popUpTo(Screen.Onboarding.route) { inclusive = true }
                        }
                    }
                )
            }

            // Recordings List
            composable(Screen.Recordings.route) {
                RecordingsListScreen(
                    onRecordingClick = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                    },
                    onStartRecording = { navController.navigate(Screen.Recording.route) },
                    onSearchClick = {
                        navController.navigate(Screen.Search.route)
                    },
                    onLiveCaptionClick = {
                        navController.navigate(Screen.LiveCaption.route)
                    },
                    onTodosClick = {
                        navController.navigate(Screen.Todos.route) { launchSingleTop = true }
                    },
                )
            }

            // Recording Detail
            composable(
                route = Screen.RecordingDetail.route,
                arguments = listOf(
                    navArgument("recordingId") { type = NavType.StringType }
                )
            ) { backStackEntry ->
                val recordingId = backStackEntry.arguments?.getString("recordingId") ?: return@composable
                RecordingDetailScreen(
                    recordingId = recordingId,
                    onNavigateBack = { navController.popBackStack() },
                    // Back to the to-dos if the person came from there; otherwise open them on top.
                    onViewTodos = {
                        navController.navigate(Screen.Todos.route) {
                            popUpTo(Screen.Todos.route) { inclusive = true }
                            launchSingleTop = true
                        }
                    },
                    onRecordYours = {
                        navController.navigate(Screen.Recording.route) {
                            popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                            launchSingleTop = true
                        }
                    }
                )
            }

            // Recording (Active Recording) - shown as tab
            composable(Screen.Recording.route) { recordEntry ->
                val guestRecordAgain by recordEntry.savedStateHandle.getStateFlow(GUEST_RECORD_AGAIN, false).collectAsState()
                RecordingScreen(
                    guestRecordAgain = guestRecordAgain,
                    onGuestRecordAgainHandled = { recordEntry.savedStateHandle[GUEST_RECORD_AGAIN] = false },
                    onRecordingComplete = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId)) {
                            popUpTo(Screen.Recordings.route) { inclusive = false }
                        }
                    },
                    onCancel = { navController.navigate(Screen.Recordings.route) },
                    onOpenSample = {
                        navController.navigate(Screen.RecordingDetail.createRoute(SampleMeeting.ID))
                    },
                    onJoinMeeting = { navController.navigate(Screen.JoinMeeting.route) },
                    showAsTab = true,
                    isAuthenticated = isAuthenticated,
                    // Pushed on top of Record, so Back (or a failed sign-in) returns to the saved recording.
                    onSignUp = { navController.navigate(Screen.Auth.route) { launchSingleTop = true } },
                    onGuestSummary = { navController.navigate(Screen.GuestSummary.route) { launchSingleTop = true } }
                )
            }

            composable(Screen.GuestSummary.route) {
                com.kreativekoala.summaryai.ui.guest.GuestSummaryScreen(
                    // Replaces this screen, so after sign-up the stack is Record -> (claim) -> the recording, as before.
                    onSignUp = {
                        navController.navigate(Screen.Auth.route) {
                            popUpTo(Screen.GuestSummary.route) { inclusive = true }
                            launchSingleTop = true
                        }
                        // A guest is here to make an account: open in Create Account mode, not Sign In.
                        navController.currentBackStackEntry?.takeIf { it.destination.route == Screen.Auth.route }
                            ?.savedStateHandle?.set(AUTH_START_SIGN_UP, true)
                    },
                    onRecordAgain = {
                        runCatching { navController.getBackStackEntry(Screen.Recording.route).savedStateHandle[GUEST_RECORD_AGAIN] = true }
                        if (!navController.popBackStack(Screen.Recording.route, inclusive = false)) {
                            navController.navigate(Screen.Recording.route) { launchSingleTop = true }
                        }
                    }
                )
            }

            // Live Caption — deaf / HoH streaming transcript
            composable(Screen.LiveCaption.route) {
                LiveCaptionScreen(
                    onNavigateBack = { navController.popBackStack() },
                )
            }

            // Todos
            composable(Screen.Todos.route) {
                TodosScreen(
                    onRecordingClick = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                    },
                    onBack = { navController.popBackStack() }
                )
            }

            // Meetings
            composable(Screen.Meetings.route) {
                MeetingsScreen(
                    onJoinMeetingClick = { navController.navigate(Screen.JoinMeeting.route) },
                    onRecordingClick = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                    },
                    onConnectCalendarClick = {
                        navController.navigate(Screen.CalendarIntegration.route)
                    }
                )
            }

            // Join Meeting - pushed from the Meetings tab's "Join a Meeting" card (not a bottom tab)
            composable(Screen.JoinMeeting.route) {
                JoinMeetingScreen(
                    onNavigateBack = { navController.popBackStack() },
                    onMeetingJoined = { recordingId ->
                        if (recordingId != null) {
                            // Navigate to recording detail to show live transcript
                            navController.navigate(Screen.RecordingDetail.createRoute(recordingId)) {
                                popUpTo(Screen.Recordings.route) { inclusive = false }
                            }
                        } else {
                            // Fallback to recordings list if no recording ID
                            navController.navigate(Screen.Recordings.route)
                        }
                    }
                )
            }

            // Calendar Integration
            composable(Screen.CalendarIntegration.route) {
                CalendarIntegrationScreen(
                    onNavigateBack = { navController.popBackStack() }
                )
            }

            // Integrations (webhook / Slack / Notion)
            composable(Screen.Integrations.route) {
                IntegrationsScreen(
                    onNavigateBack = { navController.popBackStack() }
                )
            }

            // Search
            composable(Screen.Search.route) {
                SearchScreen(
                    onRecordingClick = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                    },
                    onNavigateBack = { navController.popBackStack() },
                    onAskAllMeetings = { navController.navigate(Screen.AskAllMeetings.route) }
                )
            }

            // Cross-meeting chat (reached from Search)
            composable(Screen.AskAllMeetings.route) {
                com.kreativekoala.summaryai.ui.intelligence.AllMeetingsChatScreen(
                    onRecordingClick = { recordingId ->
                        navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                    },
                    onNavigateBack = { navController.popBackStack() }
                )
            }

            // Phone. The route stays registered while phone calls are off, so a restored back stack or a leftover
            // navigation to it cannot crash; it goes to the recordings list instead.
            composable(Screen.Phone.route) {
                if (phoneEnabled) {
                    PhoneScreen(
                        onRecordingClick = { recordingId ->
                            navController.navigate(Screen.RecordingDetail.createRoute(recordingId))
                        }
                    )
                } else {
                    LaunchedEffect(Unit) {
                        navController.navigate(Screen.Recordings.route) {
                            popUpTo(Screen.Phone.route) { inclusive = true }
                            launchSingleTop = true
                        }
                    }
                }
            }

            // Settings
            composable(Screen.Settings.route) {
                SettingsScreen(
                    onCalendarClick = {
                        navController.navigate(Screen.CalendarIntegration.route)
                    },
                    onIntegrationsClick = {
                        navController.navigate(Screen.Integrations.route)
                    },
                    onSignOut = {
                        navController.navigate(Screen.Auth.route) {
                            popUpTo(0) { inclusive = true }
                        }
                    }
                )
            }
        }
        }
    }
}
