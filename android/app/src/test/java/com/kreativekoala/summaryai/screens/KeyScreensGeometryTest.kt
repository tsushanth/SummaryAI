package com.kreativekoala.summaryai.screens

import android.Manifest
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import com.kreativekoala.screengeometry.ScreenGeometryTest
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.ui.botplan.BotPlanOfferDialog
import com.kreativekoala.summaryai.ui.recording.RecordingScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingDetailScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingsListScreen
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/*
 * Item 6 of the bug-prevention plan: the key MeetingMind screens rendered under real system-bar geometry. Each class runs
 * three renders (RatingKit-Android screengeometry): S22 with a 48 dp 3-button bar, gesture navigation insets, and
 * dark + German + 1.3x font. A test fails when a tappable element or text overlaps the status or navigation bar, or text
 * is clipped. Screens are the app's real composables and view models over a fake backend, inside the same shell as
 * NavGraph (bottom navigation on tab screens). PNG + report: app/build/outputs/screen-geometry/<screen>/.
 */

private fun ComposeContentTestRule.waitForText(text: String) =
    waitUntil(10_000) { onAllNodes(hasText(text, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }

private fun str(res: Int) = RuntimeEnvironment.getApplication().getString(res)

/** Home: the recordings list with recordings, folders, the weekly card and the New Summary button above the tab bar. */
class HomeGeometryTest : ScreenGeometryTest() {
    override val screenName = "home-recordings"

    @Composable
    override fun Screen() {
        val vm = remember { ScreenBuilders.home(TestGraph(FakeApi(FakeData.homeAnswers()))) }
        AppShell(bottomNav = true) {
            RecordingsListScreen(viewModel = vm, onRecordingClick = {}, onStartRecording = {}, onSearchClick = {})
        }
    }

    override fun ComposeContentTestRule.afterContent() = waitForText("Weekly product sync")
}

/** Home when the first load failed: "Couldn't load your recordings" + Retry must sit clear of the bars too. */
class HomeLoadFailedGeometryTest : ScreenGeometryTest() {
    override val screenName = "home-load-failed"

    @Composable
    override fun Screen() {
        val vm = remember { ScreenBuilders.home(TestGraph(FakeApi { throw FakeApi.offline() })) }
        AppShell(bottomNav = true) {
            RecordingsListScreen(viewModel = vm, onRecordingClick = {}, onStartRecording = {}, onSearchClick = {})
        }
    }

    override fun ComposeContentTestRule.afterContent() = waitForText(str(R.string.retry))
}

/** Recorder, ready to record (microphone allowed): title field, record button, upload a file. */
class RecorderGeometryTest : ScreenGeometryTest() {
    override val screenName = "recorder-ready"

    @Composable
    override fun Screen() {
        val vm = remember {
            shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
            ScreenBuilders.recorder(TestGraph(FakeApi { throw FakeApi.offline() }))
        }
        AppShell(bottomNav = true) {
            RecordingScreen(viewModel = vm, onRecordingComplete = {}, onCancel = {}, showAsTab = true)
        }
    }
}

/** Recorder when the microphone is not allowed yet: the Grant Permission panel. */
class RecorderNoMicGeometryTest : ScreenGeometryTest() {
    override val screenName = "recorder-no-mic"

    @Composable
    override fun Screen() {
        val vm = remember {
            shadowOf(RuntimeEnvironment.getApplication()).denyPermissions(Manifest.permission.RECORD_AUDIO)
            ScreenBuilders.recorder(TestGraph(FakeApi { throw FakeApi.offline() }))
        }
        AppShell(bottomNav = true) {
            RecordingScreen(viewModel = vm, onRecordingComplete = {}, onCancel = {}, showAsTab = true)
        }
    }

    override fun ComposeContentTestRule.afterContent() = waitForText(str(R.string.grant_permission))
}

/**
 * Meeting detail / summary, on the bundled sample meeting every new account sees (local content, same layout and tabs
 * as a real meeting; a real meeting adds the star, voice and template actions in the top bar).
 */
class MeetingDetailGeometryTest : ScreenGeometryTest() {
    override val screenName = "meeting-detail-summary"

    @Composable
    override fun Screen() {
        val vm = remember { ScreenBuilders.detail(TestGraph(FakeApi { throw FakeApi.offline() }), SampleMeeting.ID) }
        AppShell(bottomNav = false) {
            RecordingDetailScreen(recordingId = SampleMeeting.ID, viewModel = vm, onNavigateBack = {})
        }
    }

    override fun ComposeContentTestRule.afterContent() = waitForText(SampleMeeting.TITLE)
}

/** Settings: every section down to Sign Out and Delete account (the kit scrolls to the end and checks again). */
class SettingsGeometryTest : ScreenGeometryTest() {
    override val screenName = "settings"

    @Composable
    override fun Screen() {
        val built = remember {
            ScreenBuilders.settings(
                TestGraph(FakeApi { m ->
                    when (m) {
                        "getCalendarConnections" -> """{"connections":[]}"""
                        "getVoiceAssistant" -> """{"enabled":true,"preference":true,"mode":"coach"}"""
                        "getAttendeeRecap" -> """{"available":true,"enabled":false}"""
                        "getSummaryTemplates" -> """{"templates":[{"id":"general","name":"General","description":"Key points, decisions and action items"},{"id":"sales","name":"Sales call","description":"Needs, objections and next steps"}],"default_template":"general"}"""
                        else -> throw FakeApi.offline()
                    }
                })
            )
        }
        AppShell(bottomNav = true) { TestSettingsScreen(built) }
    }

    override fun ComposeContentTestRule.afterContent() = waitForText(str(R.string.sign_out))
}

/** Paywall: the bot-plan purchase dialog (the app's one paid offer), the win-back trial variant with the longest text. */
class BotPlanPaywallGeometryTest : ScreenGeometryTest() {
    override val screenName = "paywall-bot-plan"

    @Composable
    override fun Screen() {
        AppShell(bottomNav = true) {
            BotPlanOfferDialog(
                allowance = BotAllowance(enabled = true, tier = "free", limitMinutes = 60, remainingMinutes = 0, resetsAt = "2027-01-31T00:00:00Z", freeMinutes = 60, planMinutes = 600),
                price = "$9.99",
                busy = false,
                onBuy = {},
                onDismiss = {},
                trial = com.kreativekoala.summaryai.service.WinbackOffer.Terms(trialDays = 7, price = "$9.99", offerToken = "t"),
            )
        }
    }
}
