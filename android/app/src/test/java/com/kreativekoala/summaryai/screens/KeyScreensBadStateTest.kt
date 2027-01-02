package com.kreativekoala.summaryai.screens

import android.Manifest
import android.app.Application
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.ViewModelProvider
import com.kreativekoala.badstate.testing.BadState
import com.kreativekoala.badstate.testing.BadStateMatrix
import com.kreativekoala.badstate.testing.Failures
import com.kreativekoala.badstate.testing.RobolectricBadStates
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.ui.recording.RecordingScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingDetailScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingDetailViewModel
import com.kreativekoala.summaryai.ui.recordings.RecordingsListScreen
import com.kreativekoala.summaryai.ui.recordings.RecordingsListViewModel
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import com.kreativekoala.screengeometry.Geometry

/*
 * Item 7 of the bug-prevention plan: the key screens driven through the bad states (RatingKit-Android badstate-testing).
 * Each test asserts that something the USER can see happens (a message, a visible state, a navigation), never a silent
 * no-op (owner rule 2026-12-29), that no raw text ("HTTP 500", exception names, "Unable to resolve host") shows, that a
 * failed load does not look like "nothing here", and that leaving a screen mid-load is not treated as a failure.
 */

// Robolectric's default screen is 320 x 470 dp, where buttons overlap; every test here runs on the S22's 360 x 780 dp.
private fun str(res: Int) = RuntimeEnvironment.getApplication().getString(res)

/** Home / recordings list: the first load is the act (the fake holds it until then). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = Geometry.THREE_BUTTON)
class HomeBadStateTest {
    @get:Rule val rule = createComposeRule()

    private inner class Home : ComposeBadStateSubject(rule) {
        val fake = FakeApi(FakeData.homeAnswers())
        private val graph = TestGraph(fake)
        private val owner = TestViewModelOwner(mapOf(RecordingsListViewModel::class.java to { ScreenBuilders.home(graph) }))
        private val vm by lazy { ViewModelProvider(owner)[RecordingsListViewModel::class.java] }

        private var state: BadState? = null

        override fun setUp(state: BadState): Boolean {
            this.state = state
            val load: () -> Any? = when (state) {
                BadState.OFFLINE -> { { throw FakeApi.offline() } }
                BadState.ERROR -> { { throw FakeApi.http(500, "INTERNAL_ERROR") } }
                BadState.SESSION_EXPIRED -> { { throw FakeApi.http(401, "UNAUTHORIZED") } }
                BadState.EMPTY -> { { FakeData.EMPTY_RECORDINGS } }
                BadState.CANCELLED -> { { throw Failures.cancelled() } }
                else -> return false
            }
            val normal = FakeData.homeAnswers()
            fake.answer = { m -> if (m == "getRecordings") load() else normal(m) }
            fake.holdCalls()
            vm // built before the content so the load starts (and waits) now
            return true
        }

        override fun trigger() {
            if (state == BadState.CANCELLED) leaveScreen()
            fake.release()
        }

        @Composable
        override fun Content() = AppShell(bottomNav = true) {
            RecordingsListScreen(
                viewModel = vm,
                onRecordingClick = { nav.navigated("detail $it") },
                onStartRecording = { nav.navigated("record") },
                onSearchClick = { nav.navigated("search") },
            )
        }

        override fun onLeft() = owner.viewModelStore.clear()
    }

    private fun added(state: BadState) =
        BadStateMatrix { Home() }.assertAll(state).single().added.map { BadStateMatrix.textOf(it) }

    @Test fun offlineSaysItCouldNotLoad() {
        val seen = added(BadState.OFFLINE)
        assertTrue(seen.toString(), str(R.string.tap_recordings_load_failed) in seen)
        assertFalse("a failed load must not say there are no recordings: $seen", str(R.string.no_recordings) in seen)
    }

    @Test fun serverErrorSaysItCouldNotLoad() {
        val seen = added(BadState.ERROR)
        assertTrue(seen.toString(), str(R.string.tap_recordings_load_failed) in seen)
        assertFalse("a failed load must not say there are no recordings: $seen", str(R.string.no_recordings) in seen)
    }

    @Test fun expiredSessionSaysSignInAgain() { added(BadState.SESSION_EXPIRED) }

    @Test fun noRecordingsSaysNothingYet() {
        val seen = added(BadState.EMPTY)
        assertTrue(seen.toString(), str(R.string.no_recordings) in seen)
        assertFalse("an empty list must not say the load failed: $seen", str(R.string.tap_recordings_load_failed) in seen)
    }

    /** Leaving Home while the list is still loading: no failure message, no spinner left, nothing reported as failed. */
    @Test fun leavingMidLoadIsNotAFailure() { added(BadState.CANCELLED) }
}

/** Recorder: "Grant Permission" after the microphone was refused for good must point to Settings. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = Geometry.THREE_BUTTON)
class RecorderBadStateTest {
    @get:Rule val rule = createComposeRule()

    @Test fun micRefusedForGoodPointsToSettings() {
        val registry = RefusingPermissionRegistry()
        val run = BadStateMatrix {
            object : ComposeBadStateSubject(rule) {
                private val vm by lazy { ScreenBuilders.recorder(TestGraph(FakeApi { throw FakeApi.offline() })) }
                override fun setUp(state: BadState): Boolean {
                    if (state != BadState.PERMISSION_DENIED_FOREVER) return false
                    RobolectricBadStates.denyForever(Manifest.permission.RECORD_AUDIO)
                    vm
                    return true
                }

                @Composable override fun Content() = registry.Provide {
                    AppShell(bottomNav = true) {
                        RecordingScreen(viewModel = vm, onRecordingComplete = { nav.navigated("detail $it") }, onCancel = {}, showAsTab = true)
                    }
                }

                override fun trigger() {
                    rule.onNode(hasText(str(R.string.grant_permission)), useUnmergedTree = false).performClick()
                }
            }
        }.assertAll(BadState.PERMISSION_DENIED_FOREVER).single()
        val seen = run.added.map { BadStateMatrix.textOf(it) }
        assertTrue("the refusal must say how to turn the microphone back on: $seen (requests=${registry.requests})",
            seen.any { it.contains(str(R.string.tap_mic_blocked)) })
    }
}

/** Meeting detail: opening a meeting that cannot load says so (not a blank screen), and never shows raw error text. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = Geometry.THREE_BUTTON)
class MeetingDetailBadStateTest {
    @get:Rule val rule = createComposeRule()

    private fun matrix(state: BadState) = BadStateMatrix {
        object : ComposeBadStateSubject(rule) {
            val fake = FakeApi { throw FakeApi.offline() }
            private val owner = TestViewModelOwner(mapOf(RecordingDetailViewModel::class.java to { ScreenBuilders.detail(TestGraph(fake), "rec-1") }))
            private val vm by lazy { ViewModelProvider(owner)[RecordingDetailViewModel::class.java] }
            override fun setUp(state: BadState): Boolean {
                val err: Throwable = when (state) {
                    BadState.OFFLINE -> FakeApi.offline()
                    BadState.ERROR -> FakeApi.http(500, "INTERNAL_ERROR")
                    BadState.SESSION_EXPIRED -> FakeApi.http(401, "UNAUTHORIZED")
                    else -> return false
                }
                fake.answer = { throw err }
                fake.holdCalls()
                vm
                return true
            }

            override fun trigger() = fake.release()

            @Composable override fun Content() = AppShell(bottomNav = false) {
                RecordingDetailScreen(recordingId = "rec-1", viewModel = vm, onNavigateBack = { nav.navigated("back") })
            }
        }
    }.assertAll(state)

    @Test fun offlineSaysItCouldNotLoad() { matrix(BadState.OFFLINE) }
    @Test fun serverErrorSaysItCouldNotLoad() { matrix(BadState.ERROR) }
    @Test fun expiredSessionSaysSignInAgain() { matrix(BadState.SESSION_EXPIRED) }
}

/** Settings: links with no app to open them (no browser) say so instead of doing nothing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, qualifiers = Geometry.THREE_BUTTON)
class SettingsBadStateTest {
    @get:Rule val rule = createComposeRule()

    private fun tapWithNoApps(label: String) = BadStateMatrix {
        object : ComposeBadStateSubject(rule) {
            private val built by lazy {
                ScreenBuilders.settings(TestGraph(FakeApi { m ->
                    when (m) {
                        "getCalendarConnections" -> """{"connections":[]}"""
                        else -> throw FakeApi.offline()
                    }
                }))
            }

            override fun setUp(state: BadState): Boolean {
                if (state != BadState.NO_HANDLER_APP) return false
                built
                return true
            }

            @Composable override fun Content() = AppShell(bottomNav = true) {
                TestSettingsScreen(built, onCalendarClick = { nav.navigated("calendar") }, onSignOut = { nav.navigated("sign-in") })
            }

            override fun trigger() {
                RobolectricBadStates.noHandlerApps()
                // Scrolling animates: let the clock run for the scroll and the tap, then hand it back to the subject.
                rule.mainClock.autoAdvance = true
                rule.onNode(hasText(label)).performScrollTo().performClick()
                rule.mainClock.autoAdvance = false
            }
        }
    }.assertAll(BadState.NO_HANDLER_APP)

    @Test fun privacyPolicyWithNoBrowserSaysSo() { tapWithNoApps(str(R.string.privacy_policy)) }
    @Test fun termsWithNoBrowserSaysSo() { tapWithNoApps(str(R.string.terms_of_service)) }
    @Test fun contactUsWithNoBrowserSaysSo() { tapWithNoApps(str(R.string.contact_us)) }
}
