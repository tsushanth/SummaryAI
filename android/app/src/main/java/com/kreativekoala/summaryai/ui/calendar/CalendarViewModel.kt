package com.kreativekoala.summaryai.ui.calendar

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.FailureReporter
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.util.ApiErrors
import com.kreativekoala.summaryai.util.appLocaleContext
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.CalendarRepository
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class CalendarUiState(
    val connections: List<CalendarConnection> = emptyList(),
    val isLoading: Boolean = false,
    val oauthUrl: String? = null,
    val error: String? = null,
    /** A calendar was just connected: the screen says when its next meeting is recorded, then clears this. */
    val justConnected: CalendarConnection? = null
)

@HiltViewModel
class CalendarViewModel @Inject constructor(
    private val calendarRepository: CalendarRepository,
    private val tokenManager: TokenManager,
    private val calendarReturnStore: CalendarReturnStore,
    private val funnel: BotAllowanceSource,
    @ApplicationContext private val context: Context
) : ViewModel() {

    /** How the last browser sign-in ended, until the screen has shown it. */
    val calendarReturn: StateFlow<CalendarReturn?> = calendarReturnStore.pending

    fun consumeCalendarReturn(shown: CalendarReturn) = calendarReturnStore.consume(shown)

    private var countedReturn: CalendarReturn? = null

    /**
     * The browser brought a result back. Counted once; after a connect the list is read again a few seconds later, when
     * the server's first import has had time to find the next meeting, and the screen then confirms it.
     */
    fun onCalendarReturn(result: CalendarReturn) {
        if (result === countedReturn) return
        countedReturn = result
        when (result) {
            is CalendarReturn.Connected -> {
                funnel.track(CalendarFunnel.EVENT, "connect_returned", mapOf("provider" to (result.provider ?: "unknown")))
                viewModelScope.launch {
                    kotlinx.coroutines.delay(POST_CONNECT_RELOAD_MS)
                    val connections = calendarRepository.getConnections().getOrNull() ?: return@launch
                    val connected = connections.firstOrNull { it.provider.equals(result.provider, ignoreCase = true) }
                        ?: connections.singleOrNull()
                    _uiState.value = _uiState.value.copy(connections = connections, justConnected = connected)
                }
            }
            is CalendarReturn.Failed -> funnel.track(
                CalendarFunnel.EVENT, "connect_failed",
                mapOf("code" to (result.code.takeIf { CODE_RE.matches(it) } ?: "other"))
            )
        }
    }

    fun onConnectedConfirmationShown() {
        _uiState.value = _uiState.value.copy(justConnected = null)
    }

    /**
     * The person's on/off switch for automatic recording of one calendar. Shown switched at once; put back with a message
     * if the server refuses.
     */
    fun setAutoJoin(provider: String, on: Boolean) {
        // auto_join_on / auto_join_off are written by the server when it applies the change; not counted here too.
        val before = _uiState.value.connections
        _uiState.value = _uiState.value.copy(
            connections = before.map { if (it.provider == provider) it.copy(autoJoin = on) else it }
        )
        viewModelScope.launch {
            calendarRepository.setAutoJoin(provider, on).fold(
                onSuccess = { updated ->
                    _uiState.value = _uiState.value.copy(
                        connections = _uiState.value.connections.map { if (it.provider == provider) updated else it }
                    )
                },
                onFailure = {
                    _uiState.value = _uiState.value.copy(
                        connections = before,
                        error = appLocaleContext(context).getString(R.string.calendar_auto_join_failed)
                    )
                }
            )
        }
    }

    /** The phone has nothing that can open the sign-in page. */
    fun onNoBrowser() {
        // i18n-ok: the failure report's text, never shown
        FailureReporter.failure("calendar_connect", message = "Calendar connect failed: no app can open the sign-in page")
        _uiState.value = _uiState.value.copy(error = appLocaleContext(context).getString(R.string.calendar_no_browser))
    }

    private val isDemoMode: Boolean
        get() = tokenManager.userId?.startsWith("demo-user-") == true

    private val _uiState = MutableStateFlow(CalendarUiState())
    val uiState: StateFlow<CalendarUiState> = _uiState.asStateFlow()

    init {
        funnel.track(CalendarFunnel.EVENT, "screen_opened")
        loadConnections()
    }

    fun loadConnections() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            val result = calendarRepository.getConnections()

            result.fold(
                onSuccess = { connections ->
                    _uiState.value = _uiState.value.copy(
                        connections = connections,
                        isLoading = false,
                        error = null
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun connectGoogle() {
        if (isDemoMode) {
            _uiState.value = _uiState.value.copy(error = appLocaleContext(context).getString(R.string.calendar_demo_mode_message))
            return
        }

        funnel.track(CalendarFunnel.EVENT, "connect_tapped", mapOf("provider" to "google"))
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            val result = calendarRepository.getAuthUrl("google")

            result.fold(
                onSuccess = { url ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        oauthUrl = url
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun connectMicrosoft() {
        if (isDemoMode) {
            _uiState.value = _uiState.value.copy(error = appLocaleContext(context).getString(R.string.calendar_demo_mode_message))
            return
        }

        funnel.track(CalendarFunnel.EVENT, "connect_tapped", mapOf("provider" to "microsoft"))
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            val result = calendarRepository.getAuthUrl("microsoft")

            result.fold(
                onSuccess = { url ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        oauthUrl = url
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun disconnect(provider: String) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            val result = calendarRepository.disconnect(provider)

            result.fold(
                onSuccess = {
                    loadConnections()
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun clearOAuthUrl() {
        _uiState.value = _uiState.value.copy(oauthUrl = null)
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    private companion object {
        /** The server's first import usually finishes within a few seconds of the sign-in. */
        const val POST_CONNECT_RELOAD_MS = 4_000L
        val CODE_RE = Regex("^[a-z0-9_]{1,40}$")
    }
}
