package com.kreativekoala.summaryai.ui.intelligence

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.ActionItemsToTodosResponse
import com.kreativekoala.summaryai.data.api.models.RecordingDto
import com.kreativekoala.summaryai.data.api.models.SummaryTemplatesResponse
import com.kreativekoala.summaryai.data.repository.IntelligenceRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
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
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.Executors

/**
 * Backend v97 makes to-dos from the action items automatically and stamps `recordings.action_item_todos_at`; a press
 * after that creates nothing. The button then reads "View in Action Items" and opens the to-dos.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ActionItemsButtonStateTest {
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val created = mutableListOf<RecordingIntelligenceViewModel>()

    @Before fun setUp() = Dispatchers.setMain(main)

    @After fun tearDown() {
        runBlocking { created.forEach { it.viewModelScope.coroutineContext.job.cancelAndJoin() } }
        Dispatchers.resetMain()
        main.close()
    }

    private fun todo(id: String) =
        """{"id":"$id","user_id":"u","recording_id":"r","title":"Book the room","description":null,"is_completed":false,""" +
            """"priority":"medium","due_date":null,"completed_at":null,"created_at":"x","updated_at":"x"}"""

    @Test fun theButtonOpensToDosOnceTheRecordingIsStamped() {
        assertTrue(actionItemsButtonOpensTodos("2026-12-16T10:00:00Z", todosMadeThisSession = false))
        assertTrue(actionItemsButtonOpensTodos(null, todosMadeThisSession = true))
        assertFalse(actionItemsButtonOpensTodos(null, todosMadeThisSession = false))
        assertFalse(actionItemsButtonOpensTodos("", todosMadeThisSession = false))
    }

    @Test fun theRecordingPayloadCarriesTheStamp() {
        val base = """"id":"r","user_id":"u","audio_path":null,"audio_url":null,"file_size_bytes":null,"status":"completed","language":null"""
        assertEquals(
            "2026-12-16T10:00:00Z",
            Gson().fromJson("""{$base,"action_item_todos_at":"2026-12-16T10:00:00Z"}""", RecordingDto::class.java).actionItemTodosAt
        )
        // Older servers do not send it.
        assertNull(Gson().fromJson("{$base}", RecordingDto::class.java).actionItemTodosAt)
    }

    @Test fun theButtonResponseTellsWhetherTheRecordingHasToDos() {
        fun parse(json: String) = Gson().fromJson(json, ActionItemsToTodosResponse::class.java)
        // v97: nothing created, the existing to-dos come back in recording_todos.
        assertTrue(parse("""{"todos":[],"skipped":1,"recording_todos":[${todo("a")}]}""").recordingHasTodos)
        // Created by this press.
        assertTrue(parse("""{"todos":[${todo("a")}],"skipped":0,"recording_todos":[${todo("a")}]}""").recordingHasTodos)
        // Older server without recording_todos, nothing new.
        assertFalse(parse("""{"todos":[],"skipped":2}""").recordingHasTodos)
        // No action items at all.
        assertFalse(parse("""{"todos":[],"skipped":0,"recording_todos":[]}""").recordingHasTodos)
    }

    private fun viewModel(answer: String): RecordingIntelligenceViewModel {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, _ ->
            when (m.name) {
                "getSummaryTemplates" -> Gson().fromJson("""{"templates":[]}""", SummaryTemplatesResponse::class.java)
                "actionItemsToTodos" -> Gson().fromJson(answer, ActionItemsToTodosResponse::class.java)
                else -> throw IOException(m.name)
            }
        } as SummaryAIApi
        return RecordingIntelligenceViewModel(SavedStateHandle(mapOf("recordingId" to "r")), IntelligenceRepository(api))
            .also { created += it }
    }

    @Test fun aPressThatFindsExistingToDosSwitchesTheButton() {
        val vm = viewModel("""{"todos":[],"skipped":1,"recording_todos":[${todo("a")}]}""")
        val events = mutableListOf<IntelligenceEvent>()
        val state = runBlocking {
            val collector = CoroutineScope(main).launchEvents(vm, events)
            withContext(main) { vm.addActionItemsToTodos() }
            val s = withTimeout(5_000) { vm.state.first { it.todosMadeThisSession } }
            withTimeout(5_000) { while (synchronized(events) { events.none { it is IntelligenceEvent.TodosAdded } }) delay(10) }
            collector.cancelAndJoin()
            s
        }
        assertTrue(state.todosMadeThisSession)
        assertEquals(IntelligenceEvent.TodosAdded(0, 1), events.filterIsInstance<IntelligenceEvent.TodosAdded>().single())
    }

    @Test fun aPressWithNoActionItemsKeepsTheAddButton() {
        val vm = viewModel("""{"todos":[],"skipped":0,"recording_todos":[]}""")
        val events = mutableListOf<IntelligenceEvent>()
        runBlocking {
            val collector = CoroutineScope(main).launchEvents(vm, events)
            withContext(main) { vm.addActionItemsToTodos() }
            withTimeout(5_000) { while (synchronized(events) { events.none { it is IntelligenceEvent.TodosAdded } }) delay(10) }
            collector.cancelAndJoin()
        }
        assertFalse(vm.state.value.todosMadeThisSession)
    }

    private fun CoroutineScope.launchEvents(vm: RecordingIntelligenceViewModel, into: MutableList<IntelligenceEvent>) =
        launch { vm.events.collect { synchronized(into) { into += it } } }
}
