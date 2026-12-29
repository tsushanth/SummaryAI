package com.kreativekoala.summaryai.ui.recording

import android.Manifest
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.UploadFile
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import com.google.accompanist.permissions.ExperimentalPermissionsApi
import com.google.accompanist.permissions.isGranted
import com.google.accompanist.permissions.rememberPermissionState
import com.google.accompanist.permissions.shouldShowRationale
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.service.MicBlock
import com.kreativekoala.summaryai.service.RecordingCheck
import com.kreativekoala.summaryai.service.RecordingProblem
import com.kreativekoala.summaryai.ui.components.ConfirmDeleteAudioDialog
import com.kreativekoala.summaryai.ui.components.LiveWaveform
import com.kreativekoala.summaryai.ui.components.MmEmptyState
import com.kreativekoala.summaryai.ui.theme.RecordingRed
import com.kreativekoala.summaryai.service.review.ReviewAsk
import com.kreativekoala.summaryai.service.activation.Activation
import androidx.compose.runtime.saveable.rememberSaveable

/**
 * Live Transcribe is hidden on Android for now: Android's audio system
 * grants MediaRecorder exclusive mic access, so SpeechRecognizer can't
 * receive audio simultaneously with file recording. Re-enable once we
 * refactor to AudioRecord+MediaCodec or switch to a streaming backend.
 */
private const val LIVE_TRANSCRIBE_ENABLED = false

@OptIn(ExperimentalPermissionsApi::class, ExperimentalMaterial3Api::class)
@Composable
fun RecordingScreen(
    viewModel: RecordingViewModel = hiltViewModel(),
    onRecordingComplete: (String) -> Unit,
    onCancel: () -> Unit,
    onOpenSample: () -> Unit = {},
    /** Opens Join Meeting: the way to record an online meeting when a call app holds the microphone. */
    onJoinMeeting: () -> Unit = {},
    showAsTab: Boolean = false,
    /** False on a fresh install with no account yet (record-first): recordings stay on the phone. */
    isAuthenticated: Boolean = true,
    /** Record-first: "Get summary" or "Already have an account? Sign In" opens the sign-up screen. */
    onSignUp: () -> Unit = {},
    /** Guest first summary: "Get summary" opens the guest summary screen (which falls back to sign-up when not allowed). */
    onGuestSummary: () -> Unit = onSignUp,
    /** The guest summary screen's "Record again" came back here: show the record button. */
    guestRecordAgain: Boolean = false,
    onGuestRecordAgainHandled: () -> Unit = {},
) {
    val uiState by viewModel.uiState.collectAsState()
    LaunchedEffect(guestRecordAgain) {
        if (guestRecordAgain) {
            viewModel.recordAnother()
            onGuestRecordAgainHandled()
        }
    }
    val recordingState = uiState.recordingState

    // Record-first: a sign-in that just finished hands the phone's guest recordings to the account and uploads the newest.
    LaunchedEffect(isAuthenticated) {
        viewModel.refreshGuest()
        if (isAuthenticated) viewModel.onAccountReady()
    }

    var micDenied by rememberSaveable { mutableStateOf(false) }
    val micContext = androidx.compose.ui.platform.LocalContext.current
    // Android stops showing the microphone dialog after "Don't ask again" (or a second refusal on Android 11+); asking
    // again then answers "denied" at once, so "Grant permission" looked dead. Say where to turn it back on.
    var micBlockedNotice by remember { mutableStateOf(0) }

    // Permission handling. A grant that answers a record tap starts the recording (the view model remembers the tap);
    // the separate "Grant permission" button only allows the microphone.
    val microphonePermission = rememberPermissionState(Manifest.permission.RECORD_AUDIO) { granted ->
        viewModel.onMicPermission(granted)
        micDenied = !granted
        if (com.kreativekoala.summaryai.ui.components.TapFeedback.permissionRefusedForGood(micContext, Manifest.permission.RECORD_AUDIO, granted)) {
            micBlockedNotice++
        }
    }

    // Android 13+: the "summary is ready" push needs this permission. Asked once, at the first Stop (not at launch).
    val notifContext = androidx.compose.ui.platform.LocalContext.current
    val notifPermission = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
    ) { granted -> com.kreativekoala.summaryai.push.SummaryPushNotifications.permissionResult(notifContext, granted, "first_stop") }
    val stopAndAsk: () -> Unit = {
        viewModel.stopAndUpload()
        // A guest recording is not submitted (nothing is processing yet), so the summary-ready permission waits.
        if (isAuthenticated && com.kreativekoala.summaryai.push.SummaryPushNotifications.shouldAskAfterSubmit(notifContext)) {
            com.kreativekoala.summaryai.push.SummaryPushNotifications.markAsked(notifContext)
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    // "Upload an audio or video file": the system picker, so no storage permission is needed (owner rule: no READ_MEDIA_*).
    val pickFile = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.OpenDocument()
    ) { uri -> if (uri != null) viewModel.importFile(uri, "picker") }
    // Like the first Stop: a picked or shared file is a submit, so the summary-ready push permission is asked once here.
    val fileNotifPermission = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
    ) { granted -> com.kreativekoala.summaryai.push.SummaryPushNotifications.permissionResult(notifContext, granted, "first_file") }
    LaunchedEffect(uiState.preparingFile) {
        if (uiState.preparingFile && isAuthenticated &&
            com.kreativekoala.summaryai.push.SummaryPushNotifications.shouldAskAfterSubmit(notifContext)
        ) {
            com.kreativekoala.summaryai.push.SummaryPushNotifications.markAsked(notifContext)
            fileNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    val openPicker: () -> Unit = {
        runCatching { pickFile.launch(arrayOf("audio/*", "video/*")) }.onFailure { e ->
            // No document picker on this phone (some managed or stripped-down devices): say so instead of doing nothing.
            com.kreativekoala.summaryai.ui.components.TapFeedback.show(notifContext, R.string.tap_no_file_picker)
            com.kreativekoala.summaryai.FailureReporter.failure("file_picker", e, message = "File picker did not open") // i18n-ok: failure report
        }
    }

    // A file shared to the app from another one (MainActivity, ACTION_SEND): taken once nothing else is running.
    val sharedUri by com.kreativekoala.summaryai.service.SharedFileInbox.uri.collectAsState()
    LaunchedEffect(sharedUri, recordingState.isRecording, uiState.isUploading, uiState.preparingFile) {
        if (sharedUri != null && !recordingState.isRecording && !uiState.isUploading && !uiState.preparingFile) {
            com.kreativekoala.summaryai.service.SharedFileInbox.take()?.let { viewModel.importFile(it, "share") }
        }
    }

    // Funnel: the first-run prompt is on screen (once per install; the tracker de-dupes).
    val promptVisible = uiState.firstRun && !recordingState.isRecording && !uiState.isUploading
    LaunchedEffect(promptVisible) {
        if (promptVisible) Activation.track { firstRunPromptShown() }
    }

    // Handle upload completion. No review ask here: there is no transcript or summary yet (see ReviewAsk).
    LaunchedEffect(uiState.uploadedRecordingId) {
        uiState.uploadedRecordingId?.let { recordingId ->
            // Consume first: a first-run user has no list screen under Record, so Back from the detail returns here and
            // would otherwise re-fire this effect and bounce straight forward again.
            viewModel.onUploadedRecordingHandled(recordingId)
            onRecordingComplete(recordingId)
        }
    }

    // Error handling
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.error, recordingState.error) {
        val error = uiState.error ?: recordingState.error
        error?.let {
            ReviewAsk.onVisibleError()
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    val micBlockedText = stringResource(R.string.tap_mic_blocked)
    val settingsLabel = stringResource(R.string.settings)
    LaunchedEffect(micBlockedNotice) {
        if (micBlockedNotice > 0) {
            val result = snackbarHostState.showSnackbar(micBlockedText, actionLabel = settingsLabel, duration = SnackbarDuration.Long)
            if (result == SnackbarResult.ActionPerformed) com.kreativekoala.summaryai.ui.components.TapFeedback.openAppSettings(micContext)
        }
    }

    // Pulsing animation for recording indicator
    val infiniteTransition = rememberInfiniteTransition(label = "recording_pulse")
    val pulseScale by infiniteTransition.animateFloat(
        initialValue = 1f,
        targetValue = 1.2f,
        animationSpec = infiniteRepeatable(
            animation = tween(600, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulse_scale"
    )

    // "Record again" deletes the held audio, so it asks first; saying no returns to the choice.
    var confirmRecordAgain by rememberSaveable { mutableStateOf(false) }
    val heldRecording = uiState.held?.takeIf { recordingState.isRecording }
    // A recording stopped elsewhere while the question was open must not leave it waiting for the next one.
    LaunchedEffect(uiState.held == null) { if (uiState.held == null) confirmRecordAgain = false }
    heldRecording?.let { held ->
        if (confirmRecordAgain) {
            ConfirmDeleteAudioDialog(
                onDelete = {
                    confirmRecordAgain = false
                    viewModel.recordAgain()
                },
                onKeep = { confirmRecordAgain = false }
            )
        } else {
            RecordingCheckDialog(
                held = held,
                onKeepGoing = viewModel::keepGoing,
                onRecordAgain = { confirmRecordAgain = true },
                onUploadAnyway = viewModel::uploadAnyway,
                onJoinMeeting = onJoinMeeting,
                onDismiss = viewModel::dismissRecordingCheck
            )
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            CenterAlignedTopAppBar(
                title = { Text(stringResource(R.string.record)) },
                navigationIcon = {
                    if (!showAsTab && recordingState.isRecording) {
                        IconButton(onClick = {
                            viewModel.cancel()
                            onCancel()
                        }) {
                            Icon(Icons.Default.Close, contentDescription = stringResource(R.string.cancel))
                        }
                    }
                }
            )
        }
    ) { paddingValues ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                // Edge to edge: nothing moves out of the keyboard's way unless asked to.
                .consumeWindowInsets(paddingValues)
                .imePadding()
        ) {
            val signIn: (() -> Unit)? = if (uiState.guest) onSignUp else null
            if (uiState.guestSaved && !recordingState.isRecording && !uiState.isUploading) {
                GuestSavedContent(
                    onGetSummary = {
                        viewModel.onGetSummary()
                        onGuestSummary()
                    },
                    onRecordAnother = viewModel::recordAnother
                )
            } else if (!microphonePermission.status.isGranted && uiState.firstRun && !micDenied) {
                FirstRunRecordPrompt(
                    onRecord = {
                        viewModel.onRecordTapped(needsPermission = true)
                        microphonePermission.launchPermissionRequest()
                    },
                    onOpenSample = onOpenSample,
                    onSignIn = signIn
                )
            } else if (!microphonePermission.status.isGranted) {
                // Permission not granted
                PermissionRequest(
                    shouldShowRationale = microphonePermission.status.shouldShowRationale,
                    onRequestPermission = { microphonePermission.launchPermissionRequest() },
                    // Owner (2026-12-29): no upload button on the first-run Record screen.
                    onUploadFile = openPicker.takeUnless { uiState.firstRun }
                )
            } else if (uiState.isUploading || uiState.preparingFile) {
                // Uploading (or a picked file being made ready for its upload)
                UploadingContent(progress = uiState.uploadProgress, preparing = uiState.preparingFile && !uiState.isUploading)
            } else if (!recordingState.isRecording) {
                // Ready to record - iOS style
                ReadyToRecordContentIOS(
                    title = uiState.title,
                    onTitleChange = viewModel::updateTitle,
                    onStartRecording = {
                        viewModel.onRecordTapped()
                        viewModel.startRecording()
                    },
                    firstRun = uiState.firstRun,
                    onOpenSample = onOpenSample,
                    onSignIn = signIn,
                    // Owner (2026-12-29): no upload button on the first-run Record screen; it shows after the first recording.
                    onUploadFile = openPicker.takeUnless { uiState.firstRun }
                )
            } else {
                // Recording in progress
                RecordingContent(
                    durationSeconds = recordingState.durationSeconds,
                    isPaused = recordingState.isPaused,
                    amplitudes = recordingState.amplitudes,
                    title = uiState.title,
                    pulseScale = if (!recordingState.isPaused) pulseScale else 1f,
                    micBlock = uiState.micBlock,
                    onJoinMeeting = onJoinMeeting,
                    liveTranscribeEnabled = uiState.liveTranscribeEnabled,
                    liveTranscript = uiState.liveTranscript,
                    liveTranscribeError = uiState.liveTranscribeError,
                    onLiveTranscribeToggle = viewModel::setLiveTranscribeEnabled,
                    onTitleChange = viewModel::updateTitle,
                    onPause = viewModel::pauseRecording,
                    onResume = viewModel::resumeRecording,
                    onStop = stopAndAsk,
                    // New users (no account yet): say how long a summary needs until the recording gets there.
                    summaryMinSeconds = if (uiState.guest) GUEST_SUMMARY_MIN_SECONDS else null
                )
            }
        }
    }
}

/** Stop found nothing worth uploading. Nothing has been deleted; dismissing leaves the recording paused. */
@Composable
private fun RecordingCheckDialog(
    held: HeldRecording,
    onKeepGoing: () -> Unit,
    onRecordAgain: () -> Unit,
    onUploadAnyway: () -> Unit,
    onJoinMeeting: () -> Unit,
    onDismiss: () -> Unit
) {
    val short = held.problem == RecordingProblem.TOO_SHORT
    // The microphone gave nothing and we know why: the same words as the live warning ("No sound detected").
    val block = held.micBlock.takeIf { !short }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                stringResource(
                    when {
                        short -> R.string.recording_check_short_title
                        block != null -> R.string.mic_warning_title
                        else -> R.string.recording_check_silent_title
                    }
                )
            )
        },
        text = {
            Column {
                Text(
                    when {
                        short -> stringResource(R.string.recording_check_short_message, RecordingCheck.MIN_SECONDS)
                        block != null -> stringResource(
                            if (block.otherAppHasMic) R.string.mic_warning_other_app else R.string.mic_warning_zero
                        )
                        else -> stringResource(R.string.recording_check_silent_message)
                    }
                )
                if (block?.otherAppHasMic == true) {
                    TextButton(onClick = onJoinMeeting, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.join_meeting))
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = onKeepGoing) { Text(stringResource(R.string.recording_check_keep_going)) }
        },
        dismissButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton(onClick = onRecordAgain) { Text(stringResource(R.string.recording_check_record_again)) }
                if (held.canUploadAnyway) {
                    TextButton(onClick = onUploadAnyway) {
                        Text(stringResource(R.string.recording_check_upload_anyway))
                    }
                }
            }
        }
    )
}

/**
 * First run, microphone not yet allowed: one line saying what to do, one big record button, one short consent line
 * and a way to see the product's output first. Tapping record asks for the microphone; once allowed, the recording starts
 * (see RecordingViewModel.onMicPermission).
 */
@Composable
private fun FirstRunRecordPrompt(
    onRecord: () -> Unit,
    onOpenSample: () -> Unit,
    onSignIn: (() -> Unit)? = null
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            text = stringResource(R.string.first_run_prompt),
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(40.dp))
        val recordDescription = stringResource(R.string.first_run_record)
        Surface(
            onClick = onRecord,
            modifier = Modifier
                .size(96.dp)
                .semantics { contentDescription = recordDescription },
            shape = CircleShape,
            color = RecordingRed,
            shadowElevation = 4.dp
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                Icon(
                    imageVector = Icons.Default.Mic,
                    contentDescription = null,
                    modifier = Modifier.size(44.dp),
                    tint = Color.White
                )
            }
        }
        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = stringResource(R.string.first_run_mic_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(32.dp))
        TextButton(onClick = onOpenSample, modifier = Modifier.heightIn(min = 48.dp)) {
            Text(stringResource(R.string.first_run_see_sample))
        }
        onSignIn?.let { SignInLink(it) }
    }
}

/** Record-first, no account: the existing "Already have an account? Sign In" link. */
@Composable
private fun SignInLink(onSignIn: () -> Unit) {
    TextButton(onClick = onSignIn, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(stringResource(R.string.already_have_account))
    }
}

/**
 * Record-first, no account, after Stop: the recording is on this phone only. "Get summary" asks for sign-up; after it the
 * recording uploads and its summary opens. "Record another" keeps this one and shows the record button again.
 */
@Composable
private fun GuestSavedContent(onGetSummary: () -> Unit, onRecordAnother: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = Icons.Default.Mic,
            contentDescription = null,
            modifier = Modifier.size(48.dp),
            tint = MaterialTheme.colorScheme.primary
        )
        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = stringResource(R.string.guest_saved_title),
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = stringResource(R.string.guest_saved_line),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(32.dp))
        Button(onClick = onGetSummary, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) {
            Text(stringResource(R.string.guest_get_summary))
        }
        Spacer(modifier = Modifier.height(8.dp))
        TextButton(onClick = onRecordAnother, modifier = Modifier.heightIn(min = 48.dp)) {
            Text(stringResource(R.string.guest_record_another))
        }
    }
}

@Composable
private fun PermissionRequest(
    shouldShowRationale: Boolean,
    onRequestPermission: () -> Unit,
    onUploadFile: (() -> Unit)? = null
) {
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        MmEmptyState(
            icon = Icons.Default.Mic,
            title = stringResource(R.string.permission_required),
            message = if (shouldShowRationale) {
                stringResource(R.string.microphone_permission_rationale)
            } else {
                stringResource(R.string.microphone_permission_required)
            },
            actionLabel = stringResource(R.string.grant_permission),
            onAction = onRequestPermission
        )
        // A file needs no microphone: it can be uploaded without the permission.
        onUploadFile?.let {
            UploadFileButton(it, Modifier.align(Alignment.BottomCenter).padding(bottom = 32.dp))
        }
    }
}

@Composable
private fun UploadFileButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    OutlinedButton(onClick = onClick, modifier = modifier.heightIn(min = 48.dp)) {
        Icon(Icons.Default.UploadFile, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(modifier = Modifier.width(8.dp))
        Text(stringResource(R.string.upload_file_button))
    }
}

@Composable
private fun ReadyToRecordContent(
    onStartRecording: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            text = stringResource(R.string.tap_to_start_recording),
            style = MaterialTheme.typography.headlineSmall
        )

        Spacer(modifier = Modifier.height(48.dp))

        FilledIconButton(
            onClick = onStartRecording,
            modifier = Modifier.size(96.dp),
            colors = IconButtonDefaults.filledIconButtonColors(
                containerColor = RecordingRed
            )
        ) {
            Icon(
                imageVector = Icons.Default.Mic,
                contentDescription = stringResource(R.string.start_recording),
                modifier = Modifier.size(48.dp),
                tint = Color.White
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReadyToRecordContentIOS(
    title: String,
    onTitleChange: (String) -> Unit,
    onStartRecording: () -> Unit,
    firstRun: Boolean = false,
    onOpenSample: () -> Unit = {},
    onSignIn: (() -> Unit)? = null,
    onUploadFile: (() -> Unit)? = null
) {
    // While the title is being typed only the field and the record button need the room.
    val typing = WindowInsets.isImeVisible
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Spacer(modifier = Modifier.height(16.dp))

        if (firstRun && !typing) {
            Text(
                text = stringResource(R.string.first_run_prompt),
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(modifier = Modifier.height(16.dp))
        }

        // Recording Title input
        Text(
            text = stringResource(R.string.recording_title),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.fillMaxWidth()
        )

        Spacer(modifier = Modifier.height(8.dp))

        OutlinedTextField(
            value = title,
            onValueChange = onTitleChange,
            modifier = Modifier.fillMaxWidth(),
            placeholder = { Text(stringResource(R.string.enter_title)) },
            singleLine = true,
            shape = MaterialTheme.shapes.medium,
            colors = OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                focusedBorderColor = MaterialTheme.colorScheme.primary
            )
        )

        Spacer(modifier = Modifier.weight(1f))

        if (!typing) {
            // Large timer display (00:00)
            Text(
                text = "00 : 00",
                style = MaterialTheme.typography.displayLarge.copy(
                    fontWeight = androidx.compose.ui.text.font.FontWeight.Light,
                    letterSpacing = 8.sp
                ),
                color = MaterialTheme.colorScheme.onSurface
            )

            Spacer(modifier = Modifier.height(32.dp))

            // Ready to record text
            Text(
                text = stringResource(R.string.ready_to_record),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.height(24.dp))
        }

        // Large red circular record button
        val startDescription = stringResource(R.string.start_recording)
        Surface(
            onClick = onStartRecording,
            modifier = Modifier
                .size(80.dp)
                .semantics { contentDescription = startDescription },
            shape = CircleShape,
            color = RecordingRed,
            shadowElevation = 4.dp
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier.fillMaxSize()
            ) {
                // Inner circle (white ring effect)
                Surface(
                    modifier = Modifier.size(72.dp),
                    shape = CircleShape,
                    color = Color.Transparent,
                    border = androidx.compose.foundation.BorderStroke(3.dp, Color.White.copy(alpha = 0.3f))
                ) {}
                // Inner red circle
                Surface(
                    modifier = Modifier.size(60.dp),
                    shape = CircleShape,
                    color = RecordingRed
                ) {}
            }
        }

        if (firstRun && !typing) {
            Spacer(modifier = Modifier.height(8.dp))
            TextButton(onClick = onOpenSample, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.first_run_see_sample))
            }
        }
        if (!typing) onUploadFile?.let { upload ->
            Spacer(modifier = Modifier.height(16.dp))
            UploadFileButton(upload)
        }
        if (!typing) onSignIn?.let { SignInLink(it) }

        Spacer(modifier = Modifier.weight(1f))
    }
}

/** The server's summary minimum (backend recordingLimits.minSummarySeconds). */
private const val GUEST_SUMMARY_MIN_SECONDS = 30

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RecordingContent(
    durationSeconds: Int,
    isPaused: Boolean,
    amplitudes: List<Float>,
    title: String,
    pulseScale: Float,
    micBlock: MicBlock?,
    onJoinMeeting: () -> Unit,
    liveTranscribeEnabled: Boolean,
    liveTranscript: String,
    liveTranscribeError: String?,
    onLiveTranscribeToggle: (Boolean) -> Unit,
    onTitleChange: (String) -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onStop: () -> Unit,
    summaryMinSeconds: Int? = null
) {
    // While the title is being typed the waveform makes way, and Pause and Stop stay above the keyboard.
    val typing = WindowInsets.isImeVisible
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp, vertical = if (typing) 8.dp else 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        // Everything above the buttons scrolls when the screen is too short for it; the buttons never leave the screen.
        Column(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Live Transcribe toggle — hidden on Android (see LIVE_TRANSCRIBE_ENABLED).
            if (LIVE_TRANSCRIBE_ENABLED) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = stringResource(R.string.live_transcribe),
                        style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier.weight(1f)
                    )
                    Switch(
                        checked = liveTranscribeEnabled,
                        onCheckedChange = onLiveTranscribeToggle
                    )
                }
                Spacer(modifier = Modifier.height(16.dp))
            }

            // Recording indicator
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center
            ) {
                Box(
                    modifier = Modifier
                        .size(12.dp)
                        .scale(pulseScale)
                        .clip(CircleShape)
                        .background(if (isPaused) MaterialTheme.colorScheme.onSurfaceVariant else RecordingRed)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = if (isPaused) stringResource(R.string.recording_state_paused) else stringResource(R.string.recording_state_recording),
                    style = MaterialTheme.typography.labelLarge,
                    color = if (isPaused) MaterialTheme.colorScheme.onSurfaceVariant else RecordingRed
                )
            }

            Spacer(modifier = Modifier.height(if (typing) 8.dp else 24.dp))

            // Duration
            Text(
                text = formatDuration(durationSeconds),
                style = MaterialTheme.typography.displayMedium
            )

            // Held-short / too-short guard for new users: the summary needs this much, so say it before they stop.
            if (summaryMinSeconds != null && durationSeconds < summaryMinSeconds) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = stringResource(R.string.guest_keep_going_hint, summaryMinSeconds),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center
                )
            }

            // The microphone gives nothing: Android mutes us (a call or meeting app holds the mic), or ~10 s of exact zero.
            micBlock?.let { block ->
                Spacer(modifier = Modifier.height(12.dp))
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { liveRegion = LiveRegionMode.Polite },
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.errorContainer
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            text = stringResource(R.string.mic_warning_title),
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = stringResource(
                                if (block.otherAppHasMic) R.string.mic_warning_other_app else R.string.mic_warning_zero
                            ),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                        if (block.otherAppHasMic) {
                            TextButton(onClick = onJoinMeeting, modifier = Modifier.heightIn(min = 48.dp)) {
                                Text(stringResource(R.string.join_meeting))
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(if (typing) 8.dp else 32.dp))

            // Title input
            OutlinedTextField(
                value = title,
                onValueChange = onTitleChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.recording_title)) },
                placeholder = { Text(stringResource(R.string.untitled_recording)) },
                shape = MaterialTheme.shapes.medium,
                singleLine = true
            )

            if (!typing) {
                Spacer(modifier = Modifier.height(32.dp))

                // Waveform
                LiveWaveform(
                    amplitudes = amplitudes,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(120.dp)
                )
            }
        }

        Spacer(modifier = Modifier.height(8.dp))

        // Control buttons
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Pause/Resume button
            FilledTonalIconButton(
                onClick = if (isPaused) onResume else onPause,
                modifier = Modifier.size(64.dp)
            ) {
                Icon(
                    imageVector = if (isPaused) Icons.Default.PlayArrow else Icons.Default.Pause,
                    contentDescription = if (isPaused) stringResource(R.string.resume_recording) else stringResource(R.string.pause_recording),
                    modifier = Modifier.size(32.dp)
                )
            }

            // Stop button
            FilledIconButton(
                onClick = onStop,
                modifier = Modifier.size(80.dp),
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = RecordingRed
                )
            ) {
                Icon(
                    imageVector = Icons.Default.Stop,
                    contentDescription = stringResource(R.string.stop_recording),
                    modifier = Modifier.size(40.dp),
                    tint = Color.White
                )
            }

            // Placeholder for symmetry
            Spacer(modifier = Modifier.size(64.dp))
        }

        // Live transcript preview — gated by both the runtime toggle AND the
        // platform feature flag so Android hides it cleanly for this release.
        if (LIVE_TRANSCRIBE_ENABLED && liveTranscribeEnabled) {
            Spacer(modifier = Modifier.height(16.dp))
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = MaterialTheme.shapes.small
            ) {
                val displayText = when {
                    liveTranscribeError != null -> liveTranscribeError
                    liveTranscript.isBlank() -> stringResource(R.string.live_transcribe_listening)
                    else -> liveTranscript
                }
                Text(
                    text = displayText,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis,
                    color = when {
                        liveTranscribeError != null -> MaterialTheme.colorScheme.error
                        liveTranscript.isBlank() -> MaterialTheme.colorScheme.primary
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    fontStyle = if (liveTranscript.isBlank() && liveTranscribeError == null) FontStyle.Italic else FontStyle.Normal,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp)
                )
            }
        }

        Spacer(modifier = Modifier.height(if (typing) 0.dp else 32.dp))
    }
}

@Composable
private fun UploadingContent(progress: Float, preparing: Boolean = false) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            text = stringResource(R.string.uploading),
            style = MaterialTheme.typography.headlineSmall
        )

        Spacer(modifier = Modifier.height(24.dp))

        if (preparing) {
            // Copying the file, or taking the audio out of a video: no percentage to show yet.
            LinearProgressIndicator(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
            )
        } else {
            LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(8.dp)
            )

            Spacer(modifier = Modifier.height(16.dp))

            Text(
                text = "${(progress * 100).toInt()}%",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

private fun formatDuration(seconds: Int): String {
    val hours = seconds / 3600
    val minutes = (seconds % 3600) / 60
    val secs = seconds % 60

    return if (hours > 0) {
        String.format("%d:%02d:%02d", hours, minutes, secs)
    } else {
        String.format("%02d:%02d", minutes, secs)
    }
}
