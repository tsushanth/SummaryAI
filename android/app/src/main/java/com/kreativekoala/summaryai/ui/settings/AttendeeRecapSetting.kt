package com.kreativekoala.summaryai.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Email
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.repository.AttendeeRecapRepository
import com.kreativekoala.summaryai.ui.components.MmCard
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class AttendeeRecapUiState(
    /** True only after the server said the feature is available for this account. Until then nothing is drawn. */
    val available: Boolean = false,
    val enabled: Boolean = false,
    val saving: Boolean = false,
    val saveFailed: Boolean = false
)

/**
 * The attendee recap switch (backend GET/PUT /api/attendee-recap). Hidden while the server switch is off, and also when
 * the setting cannot be loaded (a feature most accounts do not have should not show an error). Optimistic save with
 * rollback, like the voice assistant switch.
 */
@HiltViewModel
class AttendeeRecapViewModel @Inject constructor(
    private val repository: AttendeeRecapRepository
) : ViewModel() {
    private val _state = MutableStateFlow(AttendeeRecapUiState())
    val state: StateFlow<AttendeeRecapUiState> = _state.asStateFlow()
    private var loaded = false

    fun refresh() {
        if (loaded) return
        viewModelScope.launch { load() }
    }

    fun setEnabled(enabled: Boolean) {
        viewModelScope.launch { save(enabled) }
    }

    internal suspend fun load() {
        repository.load().onSuccess { s ->
            loaded = true
            _state.update { it.copy(available = s.available, enabled = s.enabled) }
        }
    }

    internal suspend fun save(enabled: Boolean) {
        val current = _state.value
        if (!current.available || current.saving || current.enabled == enabled) return
        val previous = current.enabled
        _state.update { it.copy(enabled = enabled, saving = true, saveFailed = false) }
        repository.save(enabled).fold(
            onSuccess = { stored -> _state.update { it.copy(enabled = stored, saving = false) } },
            onFailure = { _state.update { s -> s.copy(enabled = previous, saving = false, saveFailed = true) } }
        )
    }
}

/** Settings row "Email the recap to attendees". Draws nothing unless the server reports the feature as available. */
@Composable
fun AttendeeRecapSection(viewModel: AttendeeRecapViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsState()
    LaunchedEffect(Unit) { viewModel.refresh() }
    if (!state.available) return

    MmCard(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 56.dp)
                    .toggleable(
                        value = state.enabled,
                        enabled = !state.saving,
                        role = Role.Switch,
                        onValueChange = viewModel::setEnabled
                    )
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    imageVector = Icons.Default.Email,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.width(16.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(text = stringResource(R.string.attendee_recap_title), style = MaterialTheme.typography.bodyLarge)
                    Text(
                        text = stringResource(R.string.attendee_recap_hint),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                Spacer(modifier = Modifier.width(12.dp))
                Switch(checked = state.enabled, onCheckedChange = null, enabled = !state.saving)
            }
            if (state.saveFailed) {
                Text(
                    text = stringResource(R.string.attendee_recap_save_error),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(start = 56.dp, end = 16.dp, bottom = 12.dp)
                )
            }
        }
    }
}
