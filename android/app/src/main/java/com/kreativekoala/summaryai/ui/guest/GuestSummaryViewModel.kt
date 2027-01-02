package com.kreativekoala.summaryai.ui.guest

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.repository.RecordingsRepository
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.service.GuestDevice
import com.kreativekoala.summaryai.service.GuestRecordings
import com.kreativekoala.summaryai.service.PendingUploadMeta
import com.kreativekoala.summaryai.service.activation.RecordSteps
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import java.io.File
import java.util.UUID
import javax.inject.Inject

/**
 * Guest first summary (owner 2026-12-27): the phone's newest guest recording is summarized before sign-up, once per phone.
 *
 * Steps: [GuestStep.Checking] -> [GuestStep.Notice] (what is uploaded, deleted after 24 h, one per phone) -> Uploading ->
 * Processing -> Ready ("Create an account to keep it"). Anything that rules the guest summary out (already used, server
 * busy or off, too long, no network) goes straight to the existing sign-up ([GuestStep.SignUp]), exactly as before this
 * feature. A recording shorter than the server's summary minimum (30 s) is caught here, before it uses the phone's try.
 *
 * Data: after the person taps "Upload and summarize", the audio, its title and length go to our server with a one-way
 * hash of the phone's id. The server deletes recording and summary 24 h later unless the person signs up.
 */
sealed class GuestStep {
    object Checking : GuestStep()
    data class TooShort(val minSeconds: Int) : GuestStep()
    object Notice : GuestStep()
    data class Uploading(val progress: Float) : GuestStep()
    object Processing : GuestStep()
    data class Ready(val summary: Summary, val expiresAtMs: Long?) : GuestStep()
    /** The server made no summary: too_short | no_speech. */
    data class NoSummary(val reason: String) : GuestStep()
    object Failed : GuestStep()
    /** Leave for the existing sign-up screen. */
    object SignUp : GuestStep()
}

@HiltViewModel
class GuestSummaryViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val repository: RecordingsRepository,
) : ViewModel() {

    private val _step = MutableStateFlow<GuestStep>(GuestStep.Checking)
    val step: StateFlow<GuestStep> = _step.asStateFlow()

    private var file: File? = null
    private var job: Job? = null

    init {
        start()
    }

    private fun start() {
        val f = GuestRecordings.list(context).firstOrNull()
        file = f
        if (f == null) { leave("no_recording"); return }
        val meta = PendingUploadMeta.read(f)
        // Uploaded already (the screen was left while the summary was being made): show it, no second try used.
        if (meta.claimableGuestUpload(System.currentTimeMillis())) { poll(meta.guestRecordingId!!, meta.guestToken!!); return }
        job = viewModelScope.launch {
            val eligibility = repository.guestEligibility(GuestDevice.id(context))
            val min = eligibility?.minSeconds ?: MIN_SECONDS
            when {
                eligibility == null -> leave("offline")
                !eligibility.eligible -> leave(eligibility.reason ?: "ineligible")
                meta.durationSeconds in 1 until min -> {
                    RecordSteps.step("guest_too_short", "seconds" to meta.durationSeconds)
                    _step.value = GuestStep.TooShort(min)
                }
                else -> {
                    RecordSteps.step("guest_notice_shown", "seconds" to meta.durationSeconds)
                    firebase(EVENT_NOTICE_SHOWN)
                    _step.value = GuestStep.Notice
                }
            }
        }
    }

    private fun leave(reason: String) {
        RecordSteps.step("guest_skipped", "reason" to reason)
        _step.value = GuestStep.SignUp
    }

    /** "Upload and summarize" (or "Try again" after a failure). */
    fun accept() {
        val f = file ?: return leave("no_recording")
        RecordSteps.step("guest_notice_accepted")
        job?.cancel()
        _step.value = GuestStep.Uploading(0f)
        job = viewModelScope.launch {
            var meta = PendingUploadMeta.read(f)
            if (meta.clientRecordingId == null) meta = meta.copy(clientRecordingId = UUID.randomUUID().toString()).also { it.writeFor(f) }
            val result = repository.uploadGuestRecording(
                deviceId = GuestDevice.id(context),
                title = meta.title ?: context.getString(R.string.untitled_recording),
                audioFile = f,
                durationSeconds = meta.durationSeconds,
                clientRecordingId = meta.clientRecordingId,
                savedToken = meta.guestToken,
                onStarted = { id, token, expires ->
                    // Saved before the audio is sent: a retry resumes this guest recording, sign-up claims it.
                    meta = PendingUploadMeta.read(f).copy(guestRecordingId = id, guestToken = token, guestExpiresMs = expires)
                    meta.writeFor(f)
                },
                onProgress = { p -> _step.value = GuestStep.Uploading(p) },
            )
            result.fold(
                onSuccess = { id ->
                    RecordSteps.step("guest_upload", "ok" to true, "seconds" to meta.durationSeconds)
                    firebase(EVENT_UPLOAD_OK)
                    poll(id, meta.guestToken ?: return@fold)
                },
                onFailure = { e ->
                    val code = (e as? HttpException)?.code()
                    RecordSteps.step("guest_upload", "ok" to false, "status" to (code ?: 0))
                    when (code) {
                        403, 409, 413, 429 -> leave(when (code) { 409 -> "used"; 413 -> "too_long"; 429 -> "limit"; else -> "disabled" })
                        422 -> _step.value = GuestStep.TooShort(MIN_SECONDS)
                        else -> _step.value = GuestStep.Failed
                    }
                },
            )
        }
    }

    /** "Sign up instead" on the notice, or any sign-up button on this screen. */
    fun declined() {
        RecordSteps.step("guest_notice_declined")
        _step.value = GuestStep.SignUp
    }

    /** "Create an account to keep it". */
    fun keepTapped() {
        RecordSteps.step("guest_keep_tapped")
        firebase(EVENT_KEEP_TAPPED)
        _step.value = GuestStep.SignUp
    }

    fun recordAgainTapped() {
        RecordSteps.step("guest_record_again")
    }

    private fun poll(recordingId: String, token: String) {
        job?.cancel()
        polled = true
        _step.value = GuestStep.Processing
        job = viewModelScope.launch {
            val until = System.currentTimeMillis() + POLL_LIMIT_MS
            while (System.currentTimeMillis() < until) {
                val r = repository.getGuestRecording(recordingId, token)
                val got = r.getOrNull()
                val code = (r.exceptionOrNull() as? HttpException)?.code()
                when {
                    code == 404 || code == 410 -> {
                        // The server no longer has it (24 h passed): forget the upload, the phone's copy stays.
                        file?.let { f -> PendingUploadMeta.read(f).copy(guestRecordingId = null, guestToken = null, guestExpiresMs = 0).writeFor(f) }
                        return@launch leave("expired")
                    }
                    got == null -> Unit // network: keep trying
                    got.summaryStatus == "ready" && got.summary != null -> {
                        RecordSteps.step("guest_summary", "status" to "ready")
                        firebase(EVENT_SUMMARY_SHOWN)
                        _step.value = GuestStep.Ready(got.summary, got.expiresAtMs)
                        return@launch
                    }
                    got.summaryStatus == "too_short" || got.summaryStatus == "no_speech" -> {
                        RecordSteps.step("guest_summary", "status" to got.summaryStatus)
                        _step.value = GuestStep.NoSummary(got.summaryStatus)
                        return@launch
                    }
                    got.summaryStatus != "processing" -> {
                        RecordSteps.step("guest_summary", "status" to got.summaryStatus)
                        _step.value = GuestStep.Failed
                        return@launch
                    }
                }
                delay(POLL_MS)
            }
            RecordSteps.step("guest_summary", "status" to "timeout")
            _step.value = GuestStep.Failed
        }
    }

    /** "Try again" after a failure: resumes the same guest upload when the server has it, else uploads again. */
    fun retry() {
        val f = file ?: return leave("no_recording")
        val meta = PendingUploadMeta.read(f)
        if (polled && meta.claimableGuestUpload(System.currentTimeMillis())) poll(meta.guestRecordingId!!, meta.guestToken!!)
        else accept()
    }

    /** True once the upload finished and polling started (so a failure was in making the summary, not in the upload). */
    private var polled = false

    private fun firebase(name: String) = runCatching { FirebaseAnalyticsHelper.logCustom(name, emptyMap()) }

    companion object {
        const val MIN_SECONDS = 30
        private const val POLL_MS = 3_000L
        private const val POLL_LIMIT_MS = 15 * 60_000L
        const val EVENT_NOTICE_SHOWN = "act_guest_notice_shown"
        const val EVENT_UPLOAD_OK = "act_guest_upload_ok"
        const val EVENT_SUMMARY_SHOWN = "act_guest_summary_shown"
        const val EVENT_KEEP_TAPPED = "act_guest_keep_tapped"
    }
}
