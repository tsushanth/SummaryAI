package com.kreativekoala.summaryai.ui.meetings

import android.content.ContextWrapper
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.CalendarConnectionsResponse
import com.kreativekoala.summaryai.data.api.models.ListMeetingsResponse
import com.kreativekoala.summaryai.data.local.PreferencesManager
import com.kreativekoala.summaryai.data.repository.CalendarRepository
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.data.repository.TranscriptionLanguagesRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** The Meetings tab lives on while the person connects a calendar on another screen. */
@OptIn(ExperimentalCoroutinesApi::class)
class MeetingsViewModelCalendarTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** One thread, like the app's main thread: the view model's state is only ever changed there. */
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()

    @Before fun setUp() = Dispatchers.setMain(main)
    private val created = mutableListOf<MeetingsViewModel>()

    /** Nothing may outlive the test: work left on a closed main thread would fail whichever test runs next. */
    @After fun tearDown() {
        runBlocking { created.forEach { it.viewModelScope.coroutineContext.job.cancelAndJoin() } }
        scope.cancel()
        Dispatchers.resetMain()
        main.close()
    }

    private var languagesMayAnswer = CountDownLatch(0)
    @Volatile private var connections = "[]"
    private val connected = connection(true)
    private fun connection(works: Boolean) =
        """[{"id":"c","provider":"google","provider_email":"p","sync_enabled":$works,"last_synced_at":null,"created_at":"x"}]"""

    private fun viewModel(): MeetingsViewModel {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, _ ->
            when (m.name) {
                "getCalendarConnections" -> Gson().fromJson("""{"connections":$connections}""", CalendarConnectionsResponse::class.java)
                "getMeetings" -> Gson().fromJson(
                    """{"items":[{"id":"m","status":"scheduled"}],"total":1}""", ListMeetingsResponse::class.java
                )
                "getTranscriptionLanguages" -> { languagesMayAnswer.await(5, TimeUnit.SECONDS); throw IOException("late") }
                else -> throw IOException(m.name)
            }
        } as SummaryAIApi
        val prefs = PreferencesManager(PreferenceDataStoreFactory.create(scope = scope) { File(tmp.root, "p.preferences_pb") })
        return MeetingsViewModel(ContextWrapper(null), MeetingsRepository(api), CalendarRepository(api), TranscriptionLanguagesRepository(api, prefs))
            .also { created += it }
    }

    private fun MeetingsViewModel.showAndWait(until: (MeetingsUiState) -> Boolean): MeetingsUiState = runBlocking {
        withContext(main) { onShown() }
        withTimeout(5_000) { uiState.first { !it.isLoading && it.upcomingMeetings.isNotEmpty() && until(it) } }
    }

    @Test fun aCalendarConnectedElsewhereShowsWhenTheScreenComesBack() {
        val vm = viewModel()
        assertFalse(vm.showAndWait { true }.hasCalendarConnected)
        connections = connected
        val state = vm.showAndWait { it.hasCalendarConnected }
        assertNull(state.brokenCalendar)
    }

    @Test fun aBrokenConnectionIsNotShownAsConnected() {
        connections = connection(false)
        val state = viewModel().showAndWait { it.brokenCalendar != null }
        assertFalse(state.hasCalendarConnected)
        assertEquals("Google Calendar", state.brokenCalendar!!.providerDisplayName)
    }

    @Test fun reconnectingClearsTheNotice() {
        connections = connection(false)
        val vm = viewModel()
        vm.showAndWait { it.brokenCalendar != null }
        connections = connected
        assertTrue(vm.showAndWait { it.brokenCalendar == null }.hasCalendarConnected)
    }

    /** The list of languages used to write back the state from before its request, so the calendar showed as not connected. */
    @Test fun aLateListOfLanguagesDoesNotEraseTheCalendar() {
        connections = connected
        languagesMayAnswer = CountDownLatch(1)
        val vm = viewModel()
        vm.showAndWait { it.hasCalendarConnected }
        languagesMayAnswer.countDown()
        Thread.sleep(500)
        val state = vm.uiState.value
        assertTrue(state.hasCalendarConnected)
        assertEquals(1, state.upcomingMeetings.size)
    }
}
