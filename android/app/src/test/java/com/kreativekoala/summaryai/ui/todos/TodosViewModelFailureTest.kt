package com.kreativekoala.summaryai.ui.todos

import android.content.ContextWrapper
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.ListTodosResponse
import com.kreativekoala.summaryai.data.repository.TodosRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * A failed load must not look like "no action items", and a second Save tap while the first is on its way must not
 * create a duplicate.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TodosViewModelFailureTest {
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val created = mutableListOf<TodosViewModel>()

    @Before fun setUp() = Dispatchers.setMain(main)

    @After fun tearDown() {
        runBlocking { created.forEach { it.viewModelScope.coroutineContext.job.cancelAndJoin() } }
        Dispatchers.resetMain()
        main.close()
    }

    @Volatile private var offline = true
    private val creates = AtomicInteger()

    private fun viewModel(): TodosViewModel {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, _ ->
            when (m.name) {
                "getTodos" -> if (offline) throw IOException("offline") else Gson().fromJson(
                    """{"todos":[],"meta":{"page":1,"per_page":50,"total_count":0,"total_pages":1}}""",
                    ListTodosResponse::class.java
                )
                "createTodo" -> {
                    creates.incrementAndGet()
                    Thread.sleep(300) // slow network: the second tap lands while this is on its way
                    throw IOException("offline")
                }
                else -> throw IOException(m.name)
            }
        } as SummaryAIApi
        return TodosViewModel(TodosRepository(api), ContextWrapper(null)).also { created += it }
    }

    @Test fun anEmptyListAfterAFailedLoadIsMarkedAsAFailure() = runBlocking {
        val vm = viewModel()
        withContext(main) { vm.onShown() }
        val state = withTimeout(5_000) { vm.uiState.first { !it.isLoading && it.loadFailed } }
        assertTrue(state.todos.isEmpty())
    }

    @Test fun aLaterSuccessfulLoadClearsTheFailure() = runBlocking {
        val vm = viewModel()
        withContext(main) { vm.onShown() }
        withTimeout(5_000) { vm.uiState.first { it.loadFailed } }
        offline = false
        withContext(main) { vm.refresh() }
        val state = withTimeout(5_000) { vm.uiState.first { !it.isLoading && !it.loadFailed } }
        assertTrue(state.todos.isEmpty()) // a real empty list: "no action items" is now true
    }

    @Test fun aSecondSaveTapWhileSavingSendsNothing() = runBlocking {
        val vm = viewModel()
        withContext(main) {
            vm.showAddDialog()
            vm.updateNewTodoTitle("Send the quote")
            vm.createTodo()
            vm.createTodo()
        }
        // The failure resets the flag so Save works again, and the dialog stays open with the typed text.
        val state = withTimeout(5_000) { vm.uiState.first { !it.isSaving && creates.get() == 1 } }
        assertEquals(1, creates.get())
        assertTrue(state.showAddDialog)
        assertFalse(state.isSaving)
    }
}
