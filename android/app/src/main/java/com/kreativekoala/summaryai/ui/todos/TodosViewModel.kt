package com.kreativekoala.summaryai.ui.todos

import com.kreativekoala.summaryai.service.activation.FeatureEvents
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.util.ApiErrors
import com.kreativekoala.summaryai.data.repository.TodosRepository
import com.kreativekoala.summaryai.domain.model.Todo
import com.kreativekoala.summaryai.domain.model.TodoPriority
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class TodoFilter {
    ALL,
    PENDING,
    COMPLETED
}

data class TodosUiState(
    val todos: List<Todo> = emptyList(),
    val isLoading: Boolean = false,
    val filter: TodoFilter = TodoFilter.PENDING,
    val error: String? = null,
    /** The last load failed: an empty list then means "couldn't load", not "no action items". */
    val loadFailed: Boolean = false,
    /** A create/edit is on its way: a second Save tap would make a duplicate. */
    val isSaving: Boolean = false,
    val showAddDialog: Boolean = false,
    val newTodoTitle: String = "",
    val newTodoNotes: String = "",
    val newTodoPriority: TodoPriority = TodoPriority.NONE,
    val newTodoAssignee: String = "",
    /** YYYY-MM-DD or empty */
    val newTodoDueDate: String = "",
    /** Non-null while the dialog is editing an existing todo */
    val editingTodoId: String? = null
)

@HiltViewModel
class TodosViewModel @Inject constructor(
    private val todosRepository: TodosRepository,
    @ApplicationContext private val context: Context
) : ViewModel() {

    private val _uiState = MutableStateFlow(TodosUiState())
    val uiState: StateFlow<TodosUiState> = _uiState.asStateFlow()

    /**
     * The screen came to the front (also the first time): reloads, so to-dos made elsewhere show up, such as the ones
     * the backend makes from a recording's action items after the summary. After the first load the list stays on
     * screen while it reloads.
     */
    fun onShown() {
        FeatureEvents.track(FeatureEvents.TODO_OPENED)
        loadTodos(quiet = true)
    }

    fun setFilter(filter: TodoFilter) {
        _uiState.value = _uiState.value.copy(filter = filter)
        loadTodos()
    }

    fun showAddDialog() {
        _uiState.value = _uiState.value.copy(
            showAddDialog = true,
            newTodoTitle = "",
            newTodoNotes = "",
            newTodoPriority = TodoPriority.NONE,
            newTodoAssignee = "",
            newTodoDueDate = "",
            editingTodoId = null
        )
    }

    /** Opens the add dialog filled from a spoken draft the user chose to edit. Saving goes through the normal create path. */
    fun showDialogForDraft(title: String, assignee: String?, dueDate: String?, priority: String) {
        _uiState.value = _uiState.value.copy(
            showAddDialog = true,
            newTodoTitle = title,
            newTodoNotes = "",
            newTodoPriority = when (priority.lowercase()) {
                "high" -> TodoPriority.HIGH
                "medium" -> TodoPriority.MEDIUM
                "low" -> TodoPriority.LOW
                else -> TodoPriority.NONE
            },
            newTodoAssignee = assignee.orEmpty(),
            newTodoDueDate = dueDate?.take(10).orEmpty(),
            editingTodoId = null
        )
    }

    /** Reloads the list (used after a hands-free change). */
    fun refresh() = loadTodos()

    fun showEditDialog(todo: Todo) {
        _uiState.value = _uiState.value.copy(
            showAddDialog = true,
            newTodoTitle = todo.title,
            newTodoNotes = todo.notes.orEmpty(),
            newTodoPriority = todo.priority,
            newTodoAssignee = todo.assignee.orEmpty(),
            newTodoDueDate = todo.dueDateDisplay.orEmpty(),
            editingTodoId = todo.id
        )
    }

    fun updateNewTodoAssignee(assignee: String) {
        _uiState.value = _uiState.value.copy(newTodoAssignee = assignee)
    }

    fun updateNewTodoDueDate(dueDate: String) {
        _uiState.value = _uiState.value.copy(newTodoDueDate = dueDate)
    }

    fun hideAddDialog() {
        _uiState.value = _uiState.value.copy(showAddDialog = false)
    }

    fun updateNewTodoTitle(title: String) {
        _uiState.value = _uiState.value.copy(newTodoTitle = title)
    }

    fun updateNewTodoNotes(notes: String) {
        _uiState.value = _uiState.value.copy(newTodoNotes = notes)
    }

    fun updateNewTodoPriority(priority: TodoPriority) {
        _uiState.value = _uiState.value.copy(newTodoPriority = priority)
    }

    fun createTodo() {
        val state = _uiState.value
        if (state.newTodoTitle.isBlank() || state.isSaving) return
        _uiState.value = state.copy(isSaving = true)

        viewModelScope.launch {
            val editingId = state.editingTodoId
            val result = if (editingId != null) {
                // Blank assignee is sent as "" so the backend clears it
                todosRepository.updateTodo(
                    id = editingId,
                    title = state.newTodoTitle,
                    notes = state.newTodoNotes,
                    priority = state.newTodoPriority,
                    dueDate = state.newTodoDueDate.ifBlank { null },
                    assignee = state.newTodoAssignee.trim()
                )
            } else {
                todosRepository.createTodo(
                    title = state.newTodoTitle,
                    notes = state.newTodoNotes.ifBlank { null },
                    priority = state.newTodoPriority,
                    dueDate = state.newTodoDueDate.ifBlank { null },
                    assignee = state.newTodoAssignee.trim().ifBlank { null }
                )
            }

            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(showAddDialog = false, isSaving = false)
                    loadTodos()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(isSaving = false, error = ApiErrors.userMessage(context, error))
                }
            )
        }
    }

    fun toggleTodo(todo: Todo) {
        viewModelScope.launch {
            val result = todosRepository.toggleTodo(todo.id, !todo.isCompleted)

            result.fold(
                onSuccess = { updatedTodo ->
                    val updatedList = _uiState.value.todos.map {
                        if (it.id == updatedTodo.id) updatedTodo else it
                    }
                    _uiState.value = _uiState.value.copy(todos = updatedList)
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(error = ApiErrors.userMessage(context, error))
                }
            )
        }
    }

    fun deleteTodo(todo: Todo) {
        viewModelScope.launch {
            val result = todosRepository.deleteTodo(todo.id)

            result.fold(
                onSuccess = {
                    val updatedList = _uiState.value.todos.filter { it.id != todo.id }
                    _uiState.value = _uiState.value.copy(todos = updatedList)
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(error = ApiErrors.userMessage(context, error))
                }
            )
        }
    }

    private var loadedOnce = false
    private var loading: Job? = null

    /** [quiet]: what is on screen stays there while it loads, after the first time. A newer load replaces an older one. */
    private fun loadTodos(quiet: Boolean = false) {
        loading?.cancel()
        loading = viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = !quiet || !loadedOnce)

            val isCompleted = when (_uiState.value.filter) {
                TodoFilter.ALL -> null
                TodoFilter.PENDING -> false
                TodoFilter.COMPLETED -> true
            }

            val result = todosRepository.getTodos(isCompleted = isCompleted)

            result.fold(
                onSuccess = { todos ->
                    loadedOnce = true
                    _uiState.value = _uiState.value.copy(
                        todos = todos,
                        isLoading = false,
                        loadFailed = false,
                        error = null
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        loadFailed = true,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }
}
