package com.kreativekoala.summaryai.ui.todos

import android.content.ContextWrapper
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.ListTodosResponse
import com.kreativekoala.summaryai.data.repository.TodosRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancelAndJoin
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
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** To-dos made in the background (e.g. from a recording's action items) show up when the screen comes back. */
@OptIn(ExperimentalCoroutinesApi::class)
class TodosViewModelRefreshTest {
    /** One thread, like the app's main thread. */
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val created = mutableListOf<TodosViewModel>()

    @Before fun setUp() = Dispatchers.setMain(main)

    @After fun tearDown() {
        runBlocking { created.forEach { it.viewModelScope.coroutineContext.job.cancelAndJoin() } }
        Dispatchers.resetMain()
        main.close()
    }

    @Volatile private var titles = listOf("Book the room")
    private val calls = AtomicInteger()

    private fun todo(i: Int, title: String) =
        """{"id":"t$i","user_id":"u","recording_id":"r","title":"$title","notes":null,"is_completed":false,"priority":"medium",""" +
            """"due_date":null,"completed_at":null,"created_at":"2026-12-16T00:00:00Z","updated_at":"2026-12-16T00:00:00Z"}"""

    private fun viewModel(): TodosViewModel {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, _ ->
            when (m.name) {
                "getTodos" -> {
                    calls.incrementAndGet()
                    val items = titles.mapIndexed { i, t -> todo(i, t) }.joinToString(",")
                    Gson().fromJson(
                        """{"todos":[$items],"meta":{"page":1,"per_page":50,"total_count":${titles.size},"total_pages":1}}""",
                        ListTodosResponse::class.java
                    )
                }
                else -> throw IOException(m.name)
            }
        } as SummaryAIApi
        return TodosViewModel(TodosRepository(api), ContextWrapper(null)).also { created += it }
    }

    private fun TodosViewModel.showAndWait(count: Int): TodosUiState = runBlocking {
        withContext(main) { onShown() }
        withTimeout(5_000) { uiState.first { !it.isLoading && it.todos.size == count } }
    }

    @Test fun makingTheViewModelLoadsNothingUntilTheScreenIsShown() {
        viewModel()
        Thread.sleep(100)
        assertEquals(0, calls.get())
    }

    @Test fun comingBackShowsToDosMadeInTheMeantime() {
        val vm = viewModel()
        assertEquals(listOf("Book the room"), vm.showAndWait(1).todos.map { it.title })
        titles = listOf("Book the room", "Send the quote to Laura")
        assertEquals(listOf("Book the room", "Send the quote to Laura"), vm.showAndWait(2).todos.map { it.title })
        assertEquals(2, calls.get())
    }

    /** After the first load the list stays on screen while it reloads: no skeleton flash on every return. */
    @Test fun aReloadOnReturnKeepsTheListOnScreen() {
        val vm = viewModel()
        vm.showAndWait(1)
        val seen = Collections.synchronizedList(mutableListOf<TodosUiState>())
        runBlocking {
            val watcher = CoroutineScope(main).launch { vm.uiState.collect { seen += it } }
            titles = listOf("Book the room", "Send the quote to Laura")
            vm.showAndWait(2)
            watcher.cancelAndJoin()
        }
        assertFalse(seen.any { it.isLoading })
    }
}
