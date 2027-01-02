package com.kreativekoala.summaryai.ui.recordings

import android.content.Context
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.api.models.BotStateDto
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.ui.coaching.ActiveCoachingSession
import com.kreativekoala.summaryai.ui.coaching.CoachingState
import com.kreativekoala.summaryai.data.api.models.MeetingAnalyticsDto
import com.kreativekoala.summaryai.util.ApiErrors
import com.kreativekoala.summaryai.data.repository.IntegrationsRepository
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.data.repository.RecordingsRepository
import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class DetailTab {
    SUMMARY,
    TRANSCRIPT,
    CHAT
}

data class QAMessage(
    val id: String,
    val question: String,
    val answer: String? = null,
    val isLoading: Boolean = false
)

data class AudioPlayerState(
    val isPlaying: Boolean = false,
    val currentPositionMs: Long = 0L,
    val durationMs: Long = 0L,
    val playbackSpeed: Float = 1f
) {
    val progress: Float
        get() = if (durationMs > 0) currentPositionMs.toFloat() / durationMs else 0f
}

data class RecordingDetailUiState(
    val recordingDetail: RecordingDetail? = null,
    val isLoading: Boolean = true,
    val selectedTab: DetailTab = DetailTab.SUMMARY,
    val qaMessages: List<QAMessage> = emptyList(),
    val currentQuestion: String = "",
    val isAskingQuestion: Boolean = false,
    val error: String? = null,
    val isDeleting: Boolean = false,
    val deleted: Boolean = false,
    val showLiveTranscript: Boolean = true,  // Default to live for live meetings
    val audioPlayerState: AudioPlayerState = AudioPlayerState(),
    val analytics: MeetingAnalyticsDto? = null,
    /** The meeting bot, while the meeting is live or after it failed. */
    val botState: BotStateDto? = null
)

@HiltViewModel
class RecordingDetailViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val recordingsRepository: RecordingsRepository,
    private val integrationsRepository: IntegrationsRepository,
    private val meetingsRepository: MeetingsRepository,
    private val coaching: ActiveCoachingSession,
    @ApplicationContext private val context: Context
) : ViewModel() {

    private val recordingId: String = savedStateHandle.get<String>("recordingId") ?: ""

    private val _uiState = MutableStateFlow(RecordingDetailUiState())
    val uiState: StateFlow<RecordingDetailUiState> = _uiState.asStateFlow()

    val coachingState: StateFlow<CoachingState> = coaching.state

    fun stopCoaching() = coaching.stop()

    fun retryCoaching() = coaching.retry()

    private var pollingActive = false
    private var positionUpdateActive = false

    private var exoPlayer: ExoPlayer? = null

    init {
        loadRecording()
    }

    private fun initializePlayer(audioUrl: String) {
        if (exoPlayer != null) return

        exoPlayer = ExoPlayer.Builder(context).build().apply {
            setMediaItem(MediaItem.fromUri(audioUrl))
            prepare()
            addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (playbackState == Player.STATE_READY) {
                        _uiState.value = _uiState.value.copy(
                            audioPlayerState = _uiState.value.audioPlayerState.copy(
                                durationMs = duration
                            )
                        )
                    }
                }

                // An expired audio link or no network: Play used to do nothing at all. Say so, and drop the player so
                // the next tap starts over (after a refresh the recording carries a fresh link).
                override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                    com.kreativekoala.summaryai.FailureReporter.failure(
                        flow = "audio_playback",
                        t = error,
                        message = "Playback failed: ${error.errorCodeName}", // i18n-ok: failure report, never shown
                    )
                    releasePlayer()
                    _uiState.value = _uiState.value.copy(
                        audioPlayerState = _uiState.value.audioPlayerState.copy(isPlaying = false),
                        error = context.getString(R.string.tap_playback_failed)
                    )
                }

                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    _uiState.value = _uiState.value.copy(
                        audioPlayerState = _uiState.value.audioPlayerState.copy(
                            isPlaying = isPlaying
                        )
                    )
                    if (isPlaying) {
                        startPositionUpdates()
                    } else {
                        positionUpdateActive = false
                    }
                }
            })
        }
    }

    private fun startPositionUpdates() {
        if (positionUpdateActive) return
        positionUpdateActive = true

        viewModelScope.launch {
            while (positionUpdateActive) {
                exoPlayer?.let { player ->
                    _uiState.value = _uiState.value.copy(
                        audioPlayerState = _uiState.value.audioPlayerState.copy(
                            currentPositionMs = player.currentPosition
                        )
                    )
                }
                delay(100) // Update every 100ms
            }
        }
    }

    fun togglePlayPause() {
        val audioUrl = _uiState.value.recordingDetail?.recording?.audioUrl ?: return

        if (exoPlayer == null) {
            initializePlayer(audioUrl)
        }

        exoPlayer?.let { player ->
            if (player.isPlaying) {
                player.pause()
            } else {
                player.play()
            }
        }
    }

    fun seekTo(positionMs: Long) {
        exoPlayer?.seekTo(positionMs)
        _uiState.value = _uiState.value.copy(
            audioPlayerState = _uiState.value.audioPlayerState.copy(
                currentPositionMs = positionMs
            )
        )
    }

    fun seekForward() {
        exoPlayer?.let { player ->
            val newPosition = (player.currentPosition + 10000).coerceAtMost(player.duration)
            seekTo(newPosition)
        }
    }

    fun seekBackward() {
        exoPlayer?.let { player ->
            val newPosition = (player.currentPosition - 10000).coerceAtLeast(0)
            seekTo(newPosition)
        }
    }

    fun setPlaybackSpeed(speed: Float) {
        exoPlayer?.setPlaybackSpeed(speed)
        _uiState.value = _uiState.value.copy(
            audioPlayerState = _uiState.value.audioPlayerState.copy(
                playbackSpeed = speed
            )
        )
    }

    fun selectTab(tab: DetailTab) {
        _uiState.value = _uiState.value.copy(selectedTab = tab)
    }

    fun toggleLiveTranscript(showLive: Boolean) {
        _uiState.value = _uiState.value.copy(showLiveTranscript = showLive)
    }

    fun updateQuestion(question: String) {
        _uiState.value = _uiState.value.copy(currentQuestion = question)
    }

    fun askQuestion() {
        val question = _uiState.value.currentQuestion.trim()
        if (question.isBlank()) return

        val messageId = System.currentTimeMillis().toString()
        val newMessage = QAMessage(
            id = messageId,
            question = question,
            isLoading = true
        )

        _uiState.value = _uiState.value.copy(
            qaMessages = _uiState.value.qaMessages + newMessage,
            currentQuestion = "",
            isAskingQuestion = true
        )

        viewModelScope.launch {
            val result = recordingsRepository.askQuestion(recordingId, question)

            result.fold(
                onSuccess = { answer ->
                    _uiState.value = _uiState.value.copy(
                        qaMessages = _uiState.value.qaMessages.map {
                            if (it.id == messageId) it.copy(answer = answer, isLoading = false) else it
                        },
                        isAskingQuestion = false
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        qaMessages = _uiState.value.qaMessages.map {
                            if (it.id == messageId) it.copy(
                                answer = context.getString(R.string.error_qa_failed),
                                isLoading = false
                            ) else it
                        },
                        isAskingQuestion = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    fun updateSpeakerNames(names: Map<String, String>) {
        viewModelScope.launch {
            val result = recordingsRepository.updateSpeakerNames(recordingId, names)
            result.fold(
                onSuccess = { updatedTranscript ->
                    val detail = _uiState.value.recordingDetail
                    if (detail != null) {
                        _uiState.value = _uiState.value.copy(
                            recordingDetail = detail.copy(transcript = updatedTranscript)
                        )
                    }
                    loadAnalytics() // talk time carries speaker names too
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(error = ApiErrors.userMessage(context, error))
                }
            )
        }
    }

    fun deleteRecording() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isDeleting = true)

            val result = recordingsRepository.deleteRecording(recordingId)

            result.fold(
                onSuccess = {
                    _uiState.value = _uiState.value.copy(
                        isDeleting = false,
                        deleted = true
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isDeleting = false,
                        error = ApiErrors.userMessage(context, error)
                    )
                }
            )
        }
    }

    private fun loadRecording() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)

            val result = recordingsRepository.getRecording(
                id = recordingId,
                includeTranscript = true,
                includeSummary = true
            )

            result.fold(
                onSuccess = { detail ->
                    // Default to Transcript tab for live meetings
                    val defaultTab = if (detail.recording.isLiveMeeting) {
                        DetailTab.TRANSCRIPT
                    } else {
                        DetailTab.SUMMARY
                    }

                    _uiState.value = _uiState.value.copy(
                        recordingDetail = detail,
                        isLoading = false,
                        error = null,
                        selectedTab = defaultTab
                    )

                    detail.recording.meetingId?.let { coaching.attach(it, recordingId) }
                    refreshBotState(detail.recording)

                    // Start polling if still processing
                    if (detail.recording.isProcessing) {
                        startPolling()
                    } else {
                        if (detail.transcript != null) loadAnalytics()
                        val r = detail.recording
                        if (ActionItemTodosRecheck.isRecent(r.createdAt, r.durationSeconds, System.currentTimeMillis())) {
                            recheckActionItemTodos(detail)
                        }
                    }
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

    /** Talk-time tile. Best effort: failures just hide the tile. */
    private fun loadAnalytics() {
        if (SampleMeeting.isSample(recordingId)) return // local-only content: nothing to fetch
        viewModelScope.launch {
            integrationsRepository.analytics(recordingId).onSuccess { a ->
                _uiState.value = _uiState.value.copy(analytics = a)
            }
        }
    }

    private fun startPolling() {
        if (pollingActive) return
        pollingActive = true

        viewModelScope.launch {
            var polls = 0
            while (pollingActive) {
                delay(3000)

                val result = recordingsRepository.getRecording(
                    id = recordingId,
                    includeTranscript = true,
                    includeSummary = true
                )

                result.onSuccess { detail ->
                    _uiState.value = _uiState.value.copy(recordingDetail = detail)
                    // Every other poll is often enough to say "let the bot in"; a finished recording is checked at once.
                    if (++polls % 2 == 0 || !detail.recording.isProcessing) refreshBotState(detail.recording)

                    if (!detail.recording.isProcessing) {
                        pollingActive = false
                        if (detail.transcript != null) loadAnalytics()
                        recheckActionItemTodos(detail)
                    }
                }
            }
        }
    }

    private var todosRecheckActive = false

    /**
     * The backend stamps `action_item_todos_at` just after it marks the recording completed (ActionItemTodosRecheck), so
     * a fresh recording's first completed fetch has no stamp yet. Check again until it comes, then switch the button.
     */
    private fun recheckActionItemTodos(detail: RecordingDetail) {
        if (todosRecheckActive || !ActionItemTodosRecheck.needed(detail, SampleMeeting.isSample(recordingId))) return
        todosRecheckActive = true
        viewModelScope.launch {
            try {
                val stamp = ActionItemTodosRecheck.awaitStamp(fetch = {
                    recordingsRepository.getRecording(id = recordingId).getOrNull()?.recording?.actionItemTodosAt
                })
                val current = _uiState.value.recordingDetail
                if (stamp != null && current != null && current.recording.actionItemTodosAt.isNullOrBlank()) {
                    _uiState.value = _uiState.value.copy(recordingDetail = ActionItemTodosRecheck.withStamp(current, stamp))
                }
            } finally {
                todosRecheckActive = false
            }
        }
    }

    private suspend fun refreshBotState(recording: Recording) {
        val meetingId = recording.meetingId
        if (meetingId == null || !(recording.isLiveMeeting || recording.status == RecordingStatus.FAILED)) {
            _uiState.value = _uiState.value.copy(botState = null)
            return
        }
        // A failed request keeps what was last known.
        meetingsRepository.getBotState(meetingId).onSuccess { bot ->
            _uiState.value = _uiState.value.copy(botState = bot)
        }
    }

    fun refresh() {
        loadRecording()
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    private fun releasePlayer() {
        positionUpdateActive = false
        exoPlayer?.release()
        exoPlayer = null
    }

    override fun onCleared() {
        super.onCleared()
        pollingActive = false
        releasePlayer()
    }
}
