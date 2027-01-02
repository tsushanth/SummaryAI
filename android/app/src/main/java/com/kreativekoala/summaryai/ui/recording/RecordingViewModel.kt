package com.kreativekoala.summaryai.ui.recording

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.service.AudioRecordingService
import com.kreativekoala.summaryai.service.LiveSpeechRecognizer
import com.kreativekoala.summaryai.service.MicBlock
import com.kreativekoala.summaryai.service.RecordingCheck
import com.kreativekoala.summaryai.service.RecordingProblem
import com.kreativekoala.summaryai.service.RecordingState
import com.kreativekoala.summaryai.service.UploadState
import com.kreativekoala.summaryai.service.activation.Activation
import com.kreativekoala.summaryai.service.activation.GuestFlow
import com.kreativekoala.summaryai.service.GuestRecordings
import com.kreativekoala.summaryai.service.FileImporter
import com.kreativekoala.summaryai.service.FileImportRules
import com.kreativekoala.summaryai.service.ImportState
import com.kreativekoala.summaryai.service.PendingUploadMeta
import com.kreativekoala.summaryai.service.activation.RecordStepNames
import com.kreativekoala.summaryai.service.activation.RecordSteps
import com.kreativekoala.summaryai.ui.onboarding.FirstRunState
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class RecordingUiState(
    val recordingState: RecordingState = RecordingState(),
    val title: String = "",
    val isUploading: Boolean = false,
    val uploadProgress: Float = 0f,
    val uploadedRecordingId: String? = null,
    val error: String? = null,
    val liveTranscribeEnabled: Boolean = false,
    val liveTranscript: String = "",
    val liveTranscribeError: String? = null,
    /** Brand-new user who has not started a recording yet: the Record screen shows its one-line prompt. */
    val firstRun: Boolean = false,
    /** Set when Stop found a recording not worth uploading; the recorder is paused until the user chooses. */
    val held: HeldRecording? = null,
    /** The recording in progress gets no sound, and why; null while the microphone works. */
    val micBlock: MicBlock? = null,
    /** Record-first: no account yet. Recordings stay on the phone until sign-up at "Get summary". */
    val guest: Boolean = false,
    /** A guest recording is waiting on the phone and the "Get summary" screen is showing. */
    val guestSaved: Boolean = false,
    /** A picked or shared file is being copied (or its audio taken out of a video) before its upload starts. */
    val preparingFile: Boolean = false,
)

data class HeldRecording(
    val problem: RecordingProblem,
    val durationSeconds: Int,
    val peak: Int? = null,
    /** Why the microphone gave nothing, read before the recording was paused; null when not known. */
    val micBlock: MicBlock? = null,
) {
    val canUploadAnyway: Boolean get() = RecordingCheck.canUploadAnyway(problem, durationSeconds, peak)
}

@HiltViewModel
class RecordingViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val tokenManager: TokenManager,
    private val liveSpeech: LiveSpeechRecognizer,
    private val firstRunState: FirstRunState,
    private val fileImporter: FileImporter,
) : ViewModel() {

    private val isDemoMode: Boolean
        get() = tokenManager.userId?.startsWith("demo-user-") == true

    private val isGuest: Boolean
        get() = tokenManager.userId == null

    private val _uiState = MutableStateFlow(RecordingUiState(firstRun = firstRunState.active, guest = tokenManager.userId == null))
    /** "Record another" hides the saved screen for this visit; the recording itself stays on the phone. */
    private var guestSavedHidden = false
    /** Sign-up finished while the service was not bound yet: claim and upload once it is. */
    private var claimWhenBound = false
    val uiState: StateFlow<RecordingUiState> = _uiState.asStateFlow()

    private var recordingService: AudioRecordingService? = null
    private var isBound = false
    /** Set by a record tap; consumed when the service actually reports recording (a failed start never counts). */
    private var startRequested = false
    /** A record tap that had to ask for the microphone first: the grant answer then starts the recording. */
    private val startAfterGrant = StartAfterGrant()
    /** The recording file the step flags below belong to; a new file (start or "Record again") resets them. */
    private var flagsFor: java.io.File? = null
    private var silenceWarningReported = false
    private var silencedReported = false
    /** Import attempts this screen has acted on; those that finished before it existed are not its own. */
    private var handledImport = fileImporter.lastAttempt()
    private var recordingObserverJob: Job? = null
    private var uploadObserverJob: Job? = null

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val binder = service as AudioRecordingService.RecordingBinder
            recordingService = binder.getService()
            isBound = true

            recordingObserverJob?.cancel()
            recordingObserverJob = viewModelScope.launch {
                recordingService?.recordingState?.collect { state ->
                    if (state.isRecording && startRequested) {
                        startRequested = false
                        Activation.track { recordingStarted() }
                        val guest = isGuest
                        GuestFlow.track { recordingStarted(guest) }
                        RecordSteps.track(RecordStepNames.STARTED, "again" to false, "guest" to guest)
                        firstRunState.finish()
                    }
                    if (state.outputFile != null && state.outputFile != flagsFor) {
                        flagsFor = state.outputFile
                        silenceWarningReported = false
                        silencedReported = false
                    }
                    val live = state.isRecording && !state.isPaused
                    val block = if (live) {
                        RecordingCheck.micBlock(state.systemSilenced, state.audioMode, state.otherRecordings, state.zeroRunSeconds)
                    } else null
                    if (live && state.systemSilenced && !silencedReported) {
                        silencedReported = true
                        RecordSteps.step("mic_silenced", "seconds" to state.durationSeconds, *micProps(state, block))
                    }
                    if (live && RecordingCheck.liveSilenceWarning(state.zeroRunSeconds) && !silenceWarningReported) {
                        silenceWarningReported = true
                        RecordSteps.step("live_silent_warning", "seconds" to state.durationSeconds, *micProps(state, block))
                    }
                    _uiState.value = _uiState.value.copy(
                        recordingState = state,
                        micBlock = block,
                        // A recording stopped from the notification has nothing left to ask about.
                        held = _uiState.value.held.takeIf { state.isRecording }
                    )
                    syncLiveTranscribe()
                }
            }

            uploadObserverJob?.cancel()
            uploadObserverJob = viewModelScope.launch {
                recordingService?.uploadState?.collect { state -> applyUploadState(state) }
            }
            if (claimWhenBound) onAccountReady()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            recordingService = null
            isBound = false
        }
    }

    init {
        bindService()
        refreshGuest()
        viewModelScope.launch {
            firstRunState.activeFlow.collect { active ->
                _uiState.value = _uiState.value.copy(firstRun = active)
            }
        }
        // Mirror live-speech state into the UI.
        viewModelScope.launch {
            liveSpeech.transcript.collect { text ->
                _uiState.value = _uiState.value.copy(liveTranscript = text)
            }
        }
        viewModelScope.launch {
            liveSpeech.errorMessage.collect { err ->
                _uiState.value = _uiState.value.copy(liveTranscribeError = err)
            }
        }
        viewModelScope.launch { fileImporter.state.collect { applyImportState(it) } }
    }

    /**
     * "Upload an audio or video file", or a file shared to the app ([source] picker | share). The file is prepared away
     * from this screen's scope ([FileImporter]) and then uploaded by the service like a recording, so the progress, the
     * jump to the recording and the summary are the same.
     */
    fun importFile(uri: android.net.Uri, source: String) {
        if (isDemoMode) {
            _uiState.value = _uiState.value.copy(error = context.getString(R.string.demo_mode_message))
            return
        }
        if (_uiState.value.recordingState.isRecording || _uiState.value.isUploading) return
        fileImporter.import(uri, _uiState.value.title, source)
    }

    private fun applyImportState(state: ImportState) {
        when (state) {
            ImportState.Idle -> Unit
            is ImportState.Preparing -> if (state.attempt > handledImport) {
                _uiState.value = _uiState.value.copy(preparingFile = true)
            }
            is ImportState.Refused -> {
                if (state.attempt <= handledImport) return
                handledImport = state.attempt
                val message = when (state.reason) {
                    FileImportRules.Refusal.TOO_BIG -> context.getString(R.string.upload_file_too_big, FileImportRules.MAX_HOURS)
                    FileImportRules.Refusal.UNREADABLE -> context.getString(R.string.upload_file_unreadable)
                    FileImportRules.Refusal.NO_SPACE -> context.getString(R.string.upload_file_no_space)
                }
                _uiState.value = _uiState.value.copy(preparingFile = false, error = message)
            }
            is ImportState.Ready -> {
                if (state.attempt <= handledImport) return
                handledImport = state.attempt
                _uiState.value = _uiState.value.copy(preparingFile = false)
                // A first file counts like a first recording: the Record screen's first-run prompt is done.
                firstRunState.finish()
                if (state.guest) {
                    // No account yet: kept on the phone like a guest recording; "Get summary" sends it after sign-up.
                    guestSavedHidden = false
                    refreshGuest()
                }
            }
        }
    }

    /** Toggle live transcription. Starts recognizer if recording is active. */
    fun setLiveTranscribeEnabled(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(liveTranscribeEnabled = enabled)
        syncLiveTranscribe()
    }

    private fun syncLiveTranscribe() {
        val state = _uiState.value
        val shouldRun = state.liveTranscribeEnabled && state.recordingState.isRecording && !state.recordingState.isPaused
        if (shouldRun && !liveSpeech.isRunning.value) {
            // Caption language: the meeting language picker when set, else the phone's locale (LiveCaptionLanguage).
            viewModelScope.launch {
                val tag = liveSpeech.pickerLanguageTag()
                val now = _uiState.value
                val stillWanted = now.liveTranscribeEnabled && now.recordingState.isRecording && !now.recordingState.isPaused
                if (stillWanted && !liveSpeech.isRunning.value) liveSpeech.start(languageTag = tag)
            }
        } else if (!shouldRun && liveSpeech.isRunning.value) {
            liveSpeech.stop()
        }
    }

    private fun bindService() {
        val intent = Intent(context, AudioRecordingService::class.java)
        context.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
    }

    fun updateTitle(title: String) {
        _uiState.value = _uiState.value.copy(title = title)
    }

    /**
     * The user tapped a record button (funnel event; the caller then starts, or requests the microphone first).
     * [needsPermission] is true when the caller is about to show the system permission dialog for this tap.
     */
    fun onRecordTapped(needsPermission: Boolean = false) {
        Activation.track { recordTapped() }
        RecordSteps.step("tap")
        if (needsPermission) startAfterGrant.request()
    }

    /**
     * The microphone permission answer. A grant that answers a record tap starts the recording (the user already
     * asked for it); any other grant, such as the "Grant permission" button, only allows it. A denial never starts.
     */
    fun onMicPermission(granted: Boolean) {
        Activation.track { micPermission(granted) }
        RecordSteps.step(if (granted) "mic_granted" else "mic_denied")
        if (startAfterGrant.onPermissionResult(granted)) {
            RecordSteps.step("auto_start")
            startRecording()
        }
    }

    fun startRecording() {
        startRequested = true
        val intent = Intent(context, AudioRecordingService::class.java).apply {
            action = AudioRecordingService.ACTION_START
        }
        context.startForegroundService(intent)
    }

    fun pauseRecording() {
        val intent = Intent(context, AudioRecordingService::class.java).apply {
            action = AudioRecordingService.ACTION_PAUSE
        }
        context.startService(intent)
    }

    fun resumeRecording() {
        val intent = Intent(context, AudioRecordingService::class.java).apply {
            action = AudioRecordingService.ACTION_RESUME
        }
        context.startService(intent)
    }

    fun stopAndUpload() {
        if (isDemoMode) {
            recordingService?.discardRecording()
            _uiState.value = _uiState.value.copy(error = context.getString(R.string.demo_mode_message))
            return
        }

        val service = recordingService
        if (service == null) {
            _uiState.value = _uiState.value.copy(
                error = context.getString(R.string.error_recording_file_not_found)
            )
            return
        }

        val duration = _uiState.value.recordingState.durationSeconds
        val peak = service.peakAmplitude()

        val problem = RecordingCheck.problem(duration, peak)
        if (problem != null) {
            // Read before pausing: a pause clears the live microphone readings.
            val state = service.recordingState.value
            // Pause only: the audio is not finalised, uploaded or deleted until the user chooses.
            val block = RecordingCheck.heldMicBlock(problem, peak, state.systemSilenced, state.audioMode, state.otherRecordings, state.zeroRunSeconds)
            if (!state.isPaused) service.pauseRecording()
            _uiState.value = _uiState.value.copy(held = HeldRecording(problem, duration, peak, block))
            if (problem == RecordingProblem.TOO_SHORT) {
                RecordSteps.step("held_short", "seconds" to duration, "peak" to (peak ?: -1))
            } else {
                RecordSteps.step("held_silent", "seconds" to duration, "peak" to (peak ?: -1), *micProps(state, block))
            }
            return
        }
        RecordSteps.step("stop_ok", "seconds" to duration, "peak" to (peak ?: -1))
        finishAndUpload(service, duration)
    }

    /**
     * Diagnostics for the silence steps: why (silenced | in_call | zero | none), the phone's audio mode, other active
     * recordings and the Android version. Numbers and short words only (the server drops anything else).
     */
    private fun micProps(state: RecordingState, block: MicBlock?): Array<Pair<String, Any>> = arrayOf(
        "reason" to (block?.code ?: "none"),
        "audio_mode" to state.audioMode,
        "others" to state.otherRecordings,
        "sdk" to android.os.Build.VERSION.SDK_INT,
    )

    /** Continue the same recording; what was already said stays in it. */
    fun keepGoing() {
        val held = _uiState.value.held ?: return
        _uiState.value = _uiState.value.copy(held = null)
        RecordSteps.step("keep_going", "seconds" to held.durationSeconds)
        val service = recordingService ?: return
        if (service.recordingState.value.isPaused) service.resumeRecording()
    }

    /** The user's choice to replace the held recording with a new one. */
    fun recordAgain() {
        val held = _uiState.value.held ?: return
        _uiState.value = _uiState.value.copy(held = null)
        RecordSteps.step("record_again", "seconds" to held.durationSeconds)
        val service = recordingService ?: return
        service.restartRecording()
        if (service.recordingState.value.isRecording) RecordSteps.track(RecordStepNames.STARTED, "again" to true)
    }

    fun uploadAnyway() {
        val held = _uiState.value.held?.takeIf { it.canUploadAnyway } ?: return
        val service = recordingService ?: return
        _uiState.value = _uiState.value.copy(held = null)
        RecordSteps.step("upload_anyway", "seconds" to held.durationSeconds)
        finishAndUpload(service, held.durationSeconds)
    }

    /** Dialog closed without a choice: the recording stays paused, with Resume and Stop on screen. */
    fun dismissRecordingCheck() {
        val held = _uiState.value.held ?: return
        _uiState.value = _uiState.value.copy(held = null)
        RecordSteps.step("check_dismissed", "seconds" to held.durationSeconds)
    }

    private fun finishAndUpload(service: AudioRecordingService, duration: Int) {
        val title = _uiState.value.title.ifBlank { context.getString(R.string.untitled_recording) }

        val outputFile = service.stopRecording()
        if (outputFile != null && outputFile.exists() && isGuest) {
            // Record-first: no account, so nothing is uploaded. The recording waits on the phone for "Get summary".
            Activation.track { recordingFinished(duration) }
            RecordSteps.step("guest_saved", "seconds" to duration)
            service.keepOnPhone(outputFile, title, duration)
            guestSavedHidden = false
            refreshGuest()
        } else if (outputFile != null && outputFile.exists()) {
            Activation.track { recordingFinished(duration) }
            // Hand off to the service so the upload survives Activity death.
            service.startUpload(outputFile, title, duration)
        } else {
            service.discardRecording()
            _uiState.value = _uiState.value.copy(
                error = context.getString(R.string.error_recording_file_not_found)
            )
        }
    }

    /** Re-reads whether there is an account and a guest recording waiting (start, after Stop, after sign-up). */
    fun refreshGuest() {
        val guest = isGuest
        val saved = guest && !guestSavedHidden && GuestRecordings.list(context).isNotEmpty()
        _uiState.value = _uiState.value.copy(guest = guest, guestSaved = saved)
    }

    /** "Get summary": the screen opens sign-up next. */
    fun onGetSummary() {
        GuestFlow.track { getSummaryTapped() }
    }

    /** "Record another": back to the record button; the saved recording stays on the phone. */
    fun recordAnother() {
        RecordSteps.step("guest_record_another")
        guestSavedHidden = true
        refreshGuest()
    }

    /**
     * Signed in (after "Get summary", or any sign-in on this install): the guest recordings become this account's, and the
     * newest is uploaded now, so its summary opens like any recording's. Others wait in the list with their Upload button.
     */
    fun onAccountReady() {
        val userId = tokenManager.userId ?: return
        if (!isBound || recordingService == null) { claimWhenBound = true; return }
        claimWhenBound = false
        refreshGuest()
        // Under 30 s the server makes no summary: those stay on the phone instead of failing in the list.
        GuestRecordings.keptLocal(context).takeIf { it > 0 }?.let { RecordSteps.step("guest_short_kept_local", "count" to it) }
        val claimed = GuestRecordings.claim(context, userId)
        // The one with a guest summary goes first: its upload is the claim, so the summary is in the account at once.
        val now = System.currentTimeMillis()
        val newest = claimed.firstOrNull { PendingUploadMeta.read(it).claimableGuestUpload(now) } ?: claimed.firstOrNull() ?: return
        RecordSteps.step("guest_claimed", "count" to claimed.size)
        // Taken for this upload now, so the recordings list's automatic retry cannot send it a second time meanwhile.
        AudioRecordingService.busyFiles.uploading = newest
        val meta = PendingUploadMeta.read(newest)
        val intent = Intent(context, AudioRecordingService::class.java).apply {
            action = AudioRecordingService.ACTION_UPLOAD
            putExtra(AudioRecordingService.EXTRA_FILE_PATH, newest.absolutePath)
            putExtra(AudioRecordingService.EXTRA_TITLE, meta.title ?: context.getString(R.string.untitled_recording))
            putExtra(AudioRecordingService.EXTRA_DURATION, meta.durationSeconds)
        }
        runCatching { context.startForegroundService(intent) }
            .onFailure {
                // Still due for an automatic upload (see GuestRecordings.claim): the recordings list sends it later.
                AudioRecordingService.busyFiles.finishedUploading(newest)
                RecordSteps.step("guest_upload_start_failed")
            }
    }

    fun cancel() {
        recordingService?.discardRecording()
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    /** Last finished upload the screen already navigated to; ignored so Back from the detail does not bounce forward again. */
    private var handledUploadId: String? = null

    /** The screen opened the finished recording; forget it so returning to Record shows the idle screen. */
    fun onUploadedRecordingHandled(recordingId: String) {
        handledUploadId = recordingId
        _uiState.value = _uiState.value.copy(uploadedRecordingId = null)
    }

    private fun applyUploadState(state: UploadState) {
        val incomingId = state.uploadedRecordingId?.takeIf { it != handledUploadId }
        _uiState.value = _uiState.value.copy(
            isUploading = state.isUploading,
            uploadProgress = state.progress,
            uploadedRecordingId = incomingId ?: _uiState.value.uploadedRecordingId,
            error = state.error ?: _uiState.value.error
        )
    }

    override fun onCleared() {
        super.onCleared()
        if (isBound) {
            context.unbindService(serviceConnection)
            isBound = false
        }
        liveSpeech.stop()
    }
}
