package com.kreativekoala.summaryai.ui.search

import com.kreativekoala.summaryai.service.activation.FeatureEvents
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.data.repository.OrganizeRepository
import com.kreativekoala.summaryai.data.repository.RecordingsRepository
import com.kreativekoala.summaryai.domain.model.Recording
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class SearchUiState(
    val query: String = "",
    val results: List<Recording> = emptyList(),
    val allRecordings: List<Recording> = emptyList(),
    val isLoading: Boolean = false,
    val error: String? = null,
    /** Neither the recordings list nor the server search answered: "No results" would be untrue. */
    val searchFailed: Boolean = false
)

/**
 * True when an empty result is a failure, not an answer: the local list never loaded and the server search failed or
 * was not run (queries under 2 characters are only matched locally).
 */
internal fun searchCouldNotRun(resultsEmpty: Boolean, localLoadFailed: Boolean, serverSearched: Boolean, serverFailed: Boolean): Boolean =
    resultsEmpty && localLoadFailed && (!serverSearched || serverFailed)

@HiltViewModel
class SearchViewModel @Inject constructor(
    private val recordingsRepository: RecordingsRepository,
    private val organizeRepository: OrganizeRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(SearchUiState())
    val uiState: StateFlow<SearchUiState> = _uiState.asStateFlow()

    private var searchJob: Job? = null

    private companion object {
        const val PAGE_SIZE = 50
        const val MAX_PAGES = 6
    }

    /** One search_used row per Search screen visit. */
    private var searchReported = false

    /** The last attempt to load the recordings list failed and nothing is loaded. */
    private var localLoadFailed = false

    init {
        loadAllRecordings()
    }

    private fun loadAllRecordings(): Job {
        return viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            // Backend caps per_page at 50 (a request for 100 returns HTTP 400), so page through
            val all = mutableListOf<Recording>()
            var failure: Throwable? = null
            for (page in 1..MAX_PAGES) {
                val result = recordingsRepository.getRecordings(page = page, perPage = PAGE_SIZE)
                if (result.isFailure) {
                    failure = result.exceptionOrNull()
                    break
                }
                val batch = result.getOrThrow()
                all += batch
                if (batch.size < PAGE_SIZE) break
            }

            localLoadFailed = failure != null && all.isEmpty()
            _uiState.value = if (failure == null || all.isNotEmpty()) {
                _uiState.value.copy(allRecordings = all, isLoading = false)
            } else {
                _uiState.value.copy(isLoading = false, error = failure?.message)
            }
        }
    }

    fun updateQuery(query: String) {
        _uiState.value = _uiState.value.copy(query = query)

        // Debounce search
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(300)
            // The initial load can fail (e.g. backend timeout); without a retry every search
            // then reports "No results found" for the rest of the session.
            if (query.isNotBlank() && _uiState.value.allRecordings.isEmpty()) {
                loadAllRecordings().join()
            }
            performSearch(query)
        }
    }

    private suspend fun performSearch(query: String) {
        if (query.isBlank()) {
            _uiState.value = _uiState.value.copy(results = emptyList(), searchFailed = false)
            return
        }

        val all = _uiState.value.allRecordings
        // Server-side search also matches summary and transcript text (needs >= 2 chars) and covers
        // recordings beyond the pages loaded locally.
        val serverSearched = query.trim().length >= 2
        val server = if (serverSearched) organizeRepository.search(query.trim()) else null
        val hits = server?.getOrNull().orEmpty()
        val results = mergeSearchResults(query, all, hits)
        if (!searchReported) {
            searchReported = true
            FeatureEvents.track(FeatureEvents.SEARCH_USED, "results" to results.size)
        }

        _uiState.value = _uiState.value.copy(
            results = results,
            searchFailed = searchCouldNotRun(results.isEmpty(), localLoadFailed, serverSearched, server?.isFailure == true)
        )
    }

    /** "Try again" on the failed-search screen: loads the list again and repeats the search. */
    fun retry() = updateQuery(_uiState.value.query)

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }
}
