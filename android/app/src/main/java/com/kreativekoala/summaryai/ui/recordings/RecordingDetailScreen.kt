package com.kreativekoala.summaryai.ui.recordings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PersonOutline
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import android.app.Activity
import kotlinx.coroutines.delay
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import com.kreativekoala.summaryai.service.review.ReviewAsk
import com.kreativekoala.summaryai.service.review.isOwnSummaryShown
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.util.serverTitle
import com.kreativekoala.summaryai.ui.components.MmEmptyState
import com.kreativekoala.summaryai.ui.components.SkeletonBox
import com.kreativekoala.summaryai.ui.intelligence.ActionItemsToTodosButton
import com.kreativekoala.summaryai.ui.intelligence.SummaryIntelligenceCard
import com.kreativekoala.summaryai.ui.recordings.share.EditSpeakerNamesSheet
import com.kreativekoala.summaryai.ui.recordings.share.ShareExportSheet
import kotlinx.coroutines.launch
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.service.activation.Activation
import com.kreativekoala.summaryai.ui.coaching.CoachingLivePanel
import com.kreativekoala.summaryai.ui.coaching.CoachingPhase
import com.kreativekoala.summaryai.ui.meetings.BotStatusCard
import com.kreativekoala.summaryai.ui.meetings.botIsInMeeting
import com.kreativekoala.summaryai.ui.meetings.botNotice
import com.kreativekoala.summaryai.ui.nextmeeting.GOOD_SUMMARY_MIN_SECONDS
import com.kreativekoala.summaryai.ui.nextmeeting.NextMeetingBar
import com.kreativekoala.summaryai.ui.nextmeeting.NextMeetingViewModel
import com.kreativekoala.summaryai.ui.nextmeeting.PROMPT_DELAY_MILLIS
import com.kreativekoala.summaryai.ui.nextmeeting.meetingTime
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun RecordingDetailScreen(
    recordingId: String,
    viewModel: RecordingDetailViewModel = hiltViewModel(),
    onNavigateBack: () -> Unit,
    onRecordYours: () -> Unit = {},
    onConnectCalendar: () -> Unit = {},
    nextMeeting: NextMeetingViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val detail = uiState.recordingDetail
    val coachingState by viewModel.coachingState.collectAsState()
    // The bundled sample is local-only and read-only: no star, no template regeneration, no to-do sync, no audio.
    val isSample = SampleMeeting.isSample(recordingId)

    // Funnel: a real summary was put in front of the user (sample and real are counted separately).
    val summaryShown = detail?.summary != null && detail.transcript?.hasNoSpeech != true &&
        uiState.selectedTab == DetailTab.SUMMARY
    LaunchedEffect(summaryShown, isSample) {
        if (summaryShown) Activation.track { summaryViewed(sample = isSample) }
    }

    var showDeleteDialog by remember { mutableStateOf(false) }
    var showMoreMenu by remember { mutableStateOf(false) }
    var showShareSheet by remember { mutableStateOf(false) }
    var showSpeakerEditor by remember { mutableStateOf(false) }

    // Play review: once the user's own summary has stayed on screen, with nothing open over it, no audio playing and no
    // live coach. Only while this screen is in front, so a summary that arrives in the background waits for the return.
    val activity = LocalContext.current as? Activity
    val lifecycleOwner = LocalLifecycleOwner.current
    val coachBusy = coachingState.phase == CoachingPhase.STARTING || coachingState.phase == CoachingPhase.LIVE ||
        coachingState.phase == CoachingPhase.RECONNECTING
    val summaryAtRest = isOwnSummaryShown(detail, isSample, uiState.selectedTab == DetailTab.SUMMARY) &&
        !showDeleteDialog && !showMoreMenu && !showShareSheet && !showSpeakerEditor &&
        !uiState.isDeleting && !uiState.audioPlayerState.isPlaying && !coachBusy
    LaunchedEffect(summaryAtRest, recordingId, lifecycleOwner) {
        if (!summaryAtRest) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(ReviewAsk.SETTLE_MILLIS)
            ReviewAsk.onSummaryOnScreen(activity, recordingId)
        }
    }
    // Once per account, after a good summary: record the next meeting too? Draws nothing unless the server switched it on.
    val nextMeetingState by nextMeeting.uiState.collectAsState()
    val goodSummary = summaryAtRest && (detail?.recording?.durationSeconds ?: 0) >= GOOD_SUMMARY_MIN_SECONDS
    LaunchedEffect(goodSummary, recordingId, lifecycleOwner) {
        if (!goodSummary) return@LaunchedEffect
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(PROMPT_DELAY_MILLIS)
            nextMeeting.onGoodSummary()
        }
    }
    val processingFailed = detail?.recording?.status == RecordingStatus.FAILED
    LaunchedEffect(processingFailed) { if (processingFailed) ReviewAsk.onVisibleError() }

    // Handle deletion
    LaunchedEffect(uiState.deleted) {
        if (uiState.deleted) {
            onNavigateBack()
        }
    }

    // Error handling
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            ReviewAsk.onVisibleError()
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    val nextMeetingMessage = nextMeetingState.scheduled?.let { stringResource(R.string.next_meeting_scheduled, meetingTime(it)) }
        ?: stringResource(R.string.next_meeting_failed).takeIf { nextMeetingState.failed }
    LaunchedEffect(nextMeetingMessage) {
        nextMeetingMessage?.let {
            snackbarHostState.showSnackbar(it, duration = SnackbarDuration.Long)
            nextMeeting.messageShown()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(detail?.recording?.title?.let { serverTitle(it) } ?: stringResource(R.string.recording_fallback)) },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                actions = {
                    // Spoken debrief of this meeting; draws nothing unless the hands-free feature is on.
                    detail?.takeIf { !isSample && it.summary != null }?.let {
                        com.kreativekoala.summaryai.ui.voice.VoiceEntryButton(recordingId = recordingId)
                    }
                    detail?.recording?.takeUnless { isSample }?.let { rec ->
                        com.kreativekoala.summaryai.ui.recordings.organize.StarAction(rec.id, rec.isFavorite)
                    }
                    IconButton(onClick = { showMoreMenu = true }) {
                        Icon(Icons.Default.MoreVert, contentDescription = stringResource(R.string.more))
                    }
                    DropdownMenu(
                        expanded = showMoreMenu,
                        onDismissRequest = { showMoreMenu = false }
                    ) {
                        // Export includes a public-link option that needs a server record the sample does not have.
                        if (!isSample) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.export)) },
                                onClick = {
                                    showMoreMenu = false
                                    showShareSheet = true
                                },
                                leadingIcon = { Icon(Icons.Default.Share, contentDescription = null) }
                            )
                        }
                        if (!isSample) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.ui_rename_speakers)) },
                                onClick = {
                                    showMoreMenu = false
                                    showSpeakerEditor = true
                                },
                                enabled = detail?.transcript != null,
                                leadingIcon = { Icon(Icons.Default.PersonOutline, contentDescription = null) }
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.delete)) },
                            onClick = {
                                showMoreMenu = false
                                showDeleteDialog = true
                            },
                            leadingIcon = {
                                Icon(
                                    Icons.Default.Delete,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.error
                                )
                            }
                        )
                    }
                }
            )
        }
    ) { paddingValues ->
        if (uiState.isLoading) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                SkeletonBox(Modifier.fillMaxWidth(), height = 96.dp)
                SkeletonBox(Modifier.fillMaxWidth(), height = 44.dp)
                SkeletonBox(Modifier.fillMaxWidth(0.7f), height = 18.dp)
                SkeletonBox(Modifier.fillMaxWidth(), height = 14.dp)
                SkeletonBox(Modifier.fillMaxWidth(), height = 14.dp)
                SkeletonBox(Modifier.fillMaxWidth(0.5f), height = 14.dp)
            }
        } else if (detail == null) {
            // Load failed (e.g. backend timeout): without this the screen was blank with no way out
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues),
                contentAlignment = Alignment.Center
            ) {
                MmEmptyState(
                    icon = Icons.Default.CloudOff,
                    title = stringResource(R.string.error_load_recording_failed),
                    actionLabel = stringResource(R.string.retry),
                    onAction = viewModel::refresh
                )
            }
        } else {
            // The chat question is typed at the bottom: keep it above the keyboard, and give it the player's room.
            val typing = WindowInsets.isImeVisible
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
                    .consumeWindowInsets(paddingValues)
                    .imePadding()
            ) {
                if (isSample) {
                    Text(
                        text = stringResource(R.string.sample_badge),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
                    )
                } else if (!(typing && uiState.selectedTab == DetailTab.CHAT)) {
                    // Audio player area
                    AudioPlayerCard(
                        audioPlayerState = uiState.audioPlayerState,
                        durationFormatted = detail.recording.formattedDuration,
                        audioUrl = detail.recording.audioUrl,
                        onPlayPause = viewModel::togglePlayPause,
                        onSeekForward = viewModel::seekForward,
                        onSeekBackward = viewModel::seekBackward
                    )
                }

                // Meeting bot: waiting to be let in, or why it failed and what to do.
                val botNotice = botNotice(uiState.botState)
                if (botNotice != null) {
                    BotStatusCard(botNotice, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                }

                // Processing indicator (the bot card replaces it while it has something more exact to say)
                if (detail.recording.isProcessing && botNotice == null) {
                    ProcessingIndicator(status = stringResource(detail.recording.status.labelRes))
                }

                // After the meeting: the coach's tips, or why there are none. While live they sit above the transcript.
                if (!detail.recording.isLiveMeeting && coachingState.meetingId != null &&
                    coachingState.meetingId == detail.recording.meetingId &&
                    (coachingState.phase == CoachingPhase.ENDED || coachingState.phase == CoachingPhase.NOT_STARTED)
                ) {
                    CoachingLivePanel(
                        state = coachingState,
                        onStop = viewModel::stopCoaching,
                        onRetry = viewModel::retryCoaching,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                    )
                }

                // Styled tab picker with icons
                StyledTabPicker(
                    selectedTab = uiState.selectedTab,
                    onTabSelected = { viewModel.selectTab(it) }
                )

                val hasNoSpeech = detail.transcript?.hasNoSpeech == true

                // Tab content
                Box(modifier = Modifier.weight(1f)) {
                when (uiState.selectedTab) {
                    DetailTab.SUMMARY -> SummaryTab(
                        // An empty transcript makes the model reply with "please resubmit"; hide that
                        summary = detail.summary.takeUnless { hasNoSpeech },
                        hasNoSpeech = hasNoSpeech,
                        speakerNames = detail.transcript?.speakerNames,
                        analytics = uiState.analytics,
                        headerContent = if (isSample) null else {
                            {
                                SummaryIntelligenceCard(
                                    currentTemplateId = detail.recording.summaryTemplate,
                                    onRegenerated = viewModel::refresh,
                                    onMessage = { msg -> scope.launch { snackbarHostState.showSnackbar(msg) } }
                                )
                            }
                        },
                        actionItemsFooter = if (isSample) null else { { ActionItemsToTodosButton() } }
                    )
                    DetailTab.TRANSCRIPT -> TranscriptTab(
                        transcript = detail.transcript,
                        isLiveMeeting = detail.recording.isLiveMeeting,
                        meetingId = detail.recording.meetingId,
                        showLiveTranscript = uiState.showLiveTranscript,
                        onToggleLive = { viewModel.toggleLiveTranscript(it) },
                        currentPositionMs = uiState.audioPlayerState.currentPositionMs,
                        canSeek = detail.recording.audioUrl != null,
                        onSeekTo = viewModel::seekTo,
                        botInMeeting = botIsInMeeting(uiState.botState)
                    )
                    DetailTab.CHAT -> if (isSample) {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            MmEmptyState(
                                icon = Icons.Default.PersonOutline,
                                title = stringResource(R.string.sample_chat_locked)
                            )
                        }
                    } else ChatTab(
                        qaMessages = uiState.qaMessages,
                        currentQuestion = uiState.currentQuestion,
                        isAskingQuestion = uiState.isAskingQuestion,
                        onQuestionChange = viewModel::updateQuestion,
                        onAskQuestion = viewModel::askQuestion,
                        onSuggestedQuestion = { question ->
                            viewModel.updateQuestion(question)
                            viewModel.askQuestion()
                        }
                    )
                }
                }

                if (isSample) {
                    SampleRecordYoursBar(onRecordYours = onRecordYours)
                }
                nextMeetingState.offer?.takeIf { uiState.selectedTab == DetailTab.SUMMARY }?.let { offer ->
                    NextMeetingBar(
                        offer = offer,
                        busy = nextMeetingState.busy,
                        onRecord = nextMeeting::record,
                        onConnectCalendar = {
                            nextMeeting.connect()
                            onConnectCalendar()
                        },
                        onDismiss = nextMeeting::dismiss
                    )
                }
            }
        }

        // Delete confirmation dialog
        if (showDeleteDialog) {
            AlertDialog(
                onDismissRequest = { showDeleteDialog = false },
                title = { Text(stringResource(R.string.delete_recording)) },
                text = { Text(stringResource(R.string.delete_recording_confirm_generic)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showDeleteDialog = false
                            viewModel.deleteRecording()
                        },
                        enabled = !uiState.isDeleting
                    ) {
                        Text(stringResource(R.string.delete), color = MaterialTheme.colorScheme.error)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showDeleteDialog = false }) {
                        Text(stringResource(R.string.cancel))
                    }
                }
            )
        }

        // Share / Export bottom sheet
        if (showShareSheet && detail != null) {
            ShareExportSheet(
                recording = detail.recording,
                summary = detail.summary.takeUnless { detail.transcript?.hasNoSpeech == true },
                transcript = detail.transcript,
                onDismiss = { showShareSheet = false },
                onError = { msg ->
                    showShareSheet = false
                    scope.launch { snackbarHostState.showSnackbar(msg) }
                }
            )
        }

        // Rename Speakers bottom sheet
        if (showSpeakerEditor && detail?.transcript != null) {
            EditSpeakerNamesSheet(
                transcript = detail.transcript,
                onSave = { names ->
                    viewModel.updateSpeakerNames(names)
                    showSpeakerEditor = false
                },
                onDismiss = { showSpeakerEditor = false }
            )
        }
    }
}

/** Pinned under the sample: the next step is the user's own recording. */
@Composable
private fun SampleRecordYoursBar(onRecordYours: () -> Unit) {
    Surface(tonalElevation = 3.dp, modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
            Text(
                text = stringResource(R.string.sample_cta_title),
                style = MaterialTheme.typography.titleSmall
            )
            Spacer(modifier = Modifier.height(8.dp))
            Button(
                onClick = onRecordYours,
                modifier = Modifier.fillMaxWidth().height(48.dp)
            ) {
                Text(stringResource(R.string.sample_cta_button))
            }
        }
    }
}
