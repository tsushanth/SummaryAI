package com.kreativekoala.summaryai.data.repository

import android.util.Log
import com.kreativekoala.summaryai.data.api.ProgressRequestBody
import com.kreativekoala.summaryai.data.api.RetryingUploader
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.UploadDiagnostics
import com.kreativekoala.summaryai.data.api.models.*
import com.kreativekoala.summaryai.di.UploadClient
import com.kreativekoala.summaryai.di.RelayUploadClient
import com.kreativekoala.summaryai.data.api.StorageRelay
import com.kreativekoala.summaryai.data.api.UploadRetryPolicy
import com.kreativekoala.summaryai.service.AutomaticUploadRetry
import com.kreativekoala.summaryai.service.activation.Activation
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.RecordingDetail
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.util.OutputLanguageSource
import com.kreativekoala.summaryai.domain.model.Transcript
import com.kreativekoala.summaryai.domain.model.TranscriptSegment
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import retrofit2.HttpException
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

private const val TAG = "RecordingsRepository"

/**
 * Repository for recording-related operations
 */
@Singleton
class RecordingsRepository @Inject constructor(
    private val api: SummaryAIApi,
    @UploadClient private val uploadClient: OkHttpClient,
    private val sampleStore: SampleMeetingStore,
    private val outputLanguage: OutputLanguageSource,
    @RelayUploadClient private val relayClient: OkHttpClient,
) {
    /** Where the upload relay lives; tests point it at a local server. */
    internal var apiBaseUrl: String = com.kreativekoala.summaryai.BuildConfig.API_BASE_URL

    /**
     * Get paginated list of recordings
     */
    suspend fun getRecordings(
        page: Int = 1,
        perPage: Int = 20,
        status: RecordingStatus? = null,
        filter: RecordingsFilter = RecordingsFilter()
    ): Result<List<Recording>> = withContext(Dispatchers.IO) {
        try {
            Log.i(TAG, "=== Fetching recordings - page: $page, perPage: $perPage ===")
            val response = api.getRecordings(
                page = page,
                perPage = perPage,
                status = status?.name?.lowercase(),
                folderId = filter.folderId,
                tag = filter.tag,
                recordingType = filter.recordingType,
                favorite = filter.favorite,
                from = filter.from,
                to = filter.to
            )
            Log.i(TAG, "=== Received ${response.recordings.size} recordings, total: ${response.pagination.total} ===")
            response.recordings.forEachIndexed { index, recording ->
                Log.d(TAG, "Recording[$index]: id=${recording.id}, title=${recording.title}, status=${recording.status}")
            }
            Result.success(
                SampleMeeting.mergeIntoList(
                    loaded = response.recordings.map { it.toDomain() },
                    page = page,
                    status = status,
                    filter = filter,
                    visible = sampleStore.isVisible,
                    createdAt = sampleStore.createdAt()
                )
            )
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e // the list screen was left mid-load: not a failed fetch
        } catch (e: Exception) {
            Log.e(TAG, "Failed to fetch recordings", e)
            Result.failure(e)
        }
    }

    /**
     * Get recording with optional transcript and summary
     */
    suspend fun getRecording(
        id: String,
        includeTranscript: Boolean = false,
        includeSummary: Boolean = false
    ): Result<RecordingDetail> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(id)) return@withContext Result.success(SampleMeeting.detail(sampleStore.createdAt()))
        try {
            val includes = mutableListOf<String>()
            if (includeTranscript) includes.add("transcript")
            if (includeSummary) includes.add("summary")

            val response = api.getRecording(
                id = id,
                include = if (includes.isNotEmpty()) includes.joinToString(",") else null
            )
            Result.success(response.toDomain())
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Upload a new recording. [onRetryableFailure] is called before a failed result when the audio did not reach the
     * server and the same upload may work later (see [AutomaticUploadRetry.worthRetrying]). [clientRecordingId] must be
     * the same on every attempt for this file and never used for another one.
     */
    suspend fun uploadRecording(
        title: String,
        audioFile: File,
        durationSeconds: Int,
        clientRecordingId: String? = null,
        onRetryableFailure: () -> Unit = {},
        /** Called before a failed result with the stage that failed (create, storage_put, complete): an id, never content. */
        onFailureStage: (String) -> Unit = {},
        /** The file's media type; a picked or shared file may be mp3, wav, webm and so on (the server sniffs the audio). */
        contentType: String = "audio/mp4",
        onProgress: (Float) -> Unit = {}
    ): Result<Recording> = withContext(Dispatchers.IO) {
        var stage = "create"
        var putDiagnostics: UploadDiagnostics? = null
        var putStatus: Int? = null
        val fileSize = audioFile.length()
        try {
            Log.d(TAG, "Creating recording - title: $title, duration: $durationSeconds, size: $fileSize")

            // Step 1: Create recording and get upload URL
            val createResponse = api.createRecording(
                CreateRecordingRequest(
                    title = title,
                    durationSeconds = durationSeconds,
                    fileSizeBytes = fileSize,
                    contentType = contentType,
                    outputLanguage = outputLanguage.current(),
                    clientRecordingId = clientRecordingId
                )
            )
            Log.d(TAG, "Recording created: id=${createResponse.recording.id}")

            // Step 2: Upload file to storage, unless an earlier attempt already got it there
            if (createResponse.alreadyUploaded) {
                onProgress(1f)
            } else {
                stage = "storage_put"
                val uploadInfo = createResponse.upload
                val body = ProgressRequestBody(
                    delegate = audioFile.asRequestBody(contentType.toMediaType()),
                    onProgress = onProgress
                )
                val request = Request.Builder()
                    .url(uploadInfo.url)
                    .apply {
                        uploadInfo.headers.forEach { (key, value) ->
                            addHeader(key, value)
                        }
                    }
                    .put(body)
                    .build()

                val onAttemptFailed: (UploadDiagnostics) -> Unit = { d ->
                    putDiagnostics = d
                    // Host and numbers only, never the URL (it carries the signed token).
                    Log.w(TAG, "Upload attempt failed: ${d.toLogLine()}")
                }
                // A broken connection gets one direct try, then goes through the API's relay (see StorageRelay);
                // storage answering 5xx is still retried directly.
                val direct = RetryingUploader(uploadClient, UploadRetryPolicy(maxIoAttempts = 1), onAttemptFailed = onAttemptFailed)
                val uploadResponse = try {
                    direct.execute(request, fileSize)
                } catch (e: java.io.IOException) {
                    if (!StorageRelay.worthRelaying(e)) throw e
                    val relayRequest = StorageRelay.request(apiBaseUrl, uploadInfo.url, contentType, body)
                    RetryingUploader(relayClient, stage = "relay_put", onAttemptFailed = onAttemptFailed)
                        .execute(relayRequest, fileSize)
                }
                uploadResponse.use { uploadResponse ->
                    if (!uploadResponse.isSuccessful) {
                        putStatus = uploadResponse.code
                        throw Exception("Upload failed: ${uploadResponse.code}")
                    }
                }
            }

            // Step 3: Complete upload
            stage = "complete"
            Log.d(TAG, "Completing upload for recording: ${createResponse.recording.id}")
            val completeResponse = api.completeUpload(
                id = createResponse.recording.id,
                request = CompleteUploadRequest(fileSizeBytes = fileSize)
            )
            Log.d(TAG, "Upload completed: id=${completeResponse.recording.id}, status=${completeResponse.recording.status}")

            Result.success(completeResponse.recording.toDomain())
        } catch (e: Exception) {
            if (AutomaticUploadRetry.worthRetrying(stage, e, putDiagnostics?.status)) onRetryableFailure()
            onFailureStage(putStatus?.let { "${stage}_http_$it" } ?: stage)
            // Stable message per stage + exception class (no titles, ids or URLs) so the reporter dedupes it.
            if (e !is kotlinx.coroutines.CancellationException) {
                com.kreativekoala.summaryai.FailureReporter.failure(
                    flow = "recording_upload",
                    t = e,
                    message = "Recording upload failed at $stage: ${e.javaClass.simpleName}",
                    context = failureContext(stage, e, putDiagnostics, fileSize),
                )
            }
            Result.failure(e)
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Guest first summary (2026-12-27): the phone's one recording summarized before sign-up (backend routes/guest.ts)
    // ---------------------------------------------------------------------------------------------------------------

    /** Whether this phone may still make its guest upload. Null when the server could not be asked. */
    suspend fun guestEligibility(deviceId: String): GuestEligibilityResponse? = withContext(Dispatchers.IO) {
        runCatching { api.guestEligibility(deviceId) }.getOrNull()
    }

    /**
     * Uploads [audioFile] as this phone's guest recording and starts its summary. [onStarted] gets the recording id, token
     * and expiry as soon as the server made them (before the audio is sent), so a retry after a failure or app death
     * resumes the same guest recording ([savedToken]) instead of using up another try.
     */
    suspend fun uploadGuestRecording(
        deviceId: String,
        title: String,
        audioFile: File,
        durationSeconds: Int,
        clientRecordingId: String?,
        savedToken: String?,
        onStarted: (recordingId: String, token: String, expiresAtMs: Long) -> Unit,
        onProgress: (Float) -> Unit = {},
    ): Result<String> = withContext(Dispatchers.IO) {
        var stage = "guest_create"
        val fileSize = audioFile.length()
        try {
            val created = api.createGuestRecording(
                GuestCreateRequest(
                    deviceId = deviceId,
                    title = title,
                    durationSeconds = durationSeconds,
                    fileSizeBytes = fileSize,
                    outputLanguage = outputLanguage.current(),
                    clientRecordingId = clientRecordingId,
                ),
                token = savedToken,
            )
            val recordingId = created.recording.id
            val token = created.guestToken
            onStarted(recordingId, token, parseIsoMs(created.guestExpiresAt) ?: (System.currentTimeMillis() + 24 * 3600_000L))

            stage = "guest_put"
            val body = ProgressRequestBody(delegate = audioFile.asRequestBody("audio/mp4".toMediaType()), onProgress = onProgress)
            val request = Request.Builder()
                .url(created.upload.url)
                .apply { created.upload.headers.forEach { (k, v) -> addHeader(k, v) } }
                .put(body)
                .build()
            val direct = RetryingUploader(uploadClient, UploadRetryPolicy(maxIoAttempts = 1))
            val response = try {
                direct.execute(request, fileSize)
            } catch (e: java.io.IOException) {
                if (!StorageRelay.worthRelaying(e)) throw e
                val relay = StorageRelay.request(apiBaseUrl, created.upload.url, "audio/mp4", body).newBuilder()
                    .header("X-Guest-Token", token)
                    .header("X-Guest-Recording", recordingId)
                    .build()
                RetryingUploader(relayClient, stage = "relay_put").execute(relay, fileSize)
            }
            response.use { if (!it.isSuccessful) throw Exception("Upload failed: ${it.code}") }

            stage = "guest_complete"
            val done = api.completeGuestUpload(recordingId, token, CompleteUploadRequest(fileSizeBytes = fileSize))
            if (!done.isSuccessful) throw HttpException(done)
            Result.success(recordingId)
        } catch (e: Exception) {
            if (e !is kotlinx.coroutines.CancellationException) {
                com.kreativekoala.summaryai.FailureReporter.failure(
                    flow = "guest_upload",
                    t = e,
                    message = "Guest upload failed at $stage: ${e.javaClass.simpleName}", // i18n-ok: failure report, not shown
                    context = mapOf("stage" to stage, "status" to ((e as? HttpException)?.code()?.toString() ?: "none")),
                )
            }
            Result.failure(e)
        }
    }

    /** The guest recording with its summary once ready, and why there is none ([GuestRecording.summaryStatus]). */
    suspend fun getGuestRecording(recordingId: String, token: String): Result<GuestRecording> = withContext(Dispatchers.IO) {
        runCatching {
            val r = api.getGuestRecording(recordingId, token)
            GuestRecording(
                recording = r.recording.toDomain(),
                summary = r.summary?.toDomain(),
                summaryStatus = r.summaryStatus ?: "processing",
                expiresAtMs = r.guestExpiresAt?.let { parseIsoMs(it) },
            )
        }
    }

    /**
     * Signed in now: moves the guest recording to the account on the server. [GuestClaim.Gone] when the server no longer
     * has it (24 h passed, or the token is not known): the phone's copy must then be uploaded as a normal recording.
     */
    suspend fun claimGuestRecording(recordingId: String, token: String): GuestClaim = withContext(Dispatchers.IO) {
        try {
            GuestClaim.Claimed(api.claimGuestRecording(recordingId, token).recording.toDomain())
        } catch (e: HttpException) {
            if (e.code() == 404 || e.code() == 410) GuestClaim.Gone else GuestClaim.Failed(e)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            GuestClaim.Failed(e)
        }
    }

    /**
     * Context sent with a final upload failure. The storage PUT carries the diagnostics of its last attempt; an
     * API call that failed with an HTTP error (create / complete) carries the same fields from its response.
     */
    private fun failureContext(
        stage: String,
        e: Exception,
        putDiagnostics: UploadDiagnostics?,
        bytes: Long,
    ): Map<String, String> {
        val diagnostics = when {
            stage == "storage_put" -> putDiagnostics
            e is HttpException -> e.response()?.raw()?.let { raw ->
                UploadDiagnostics.fromResponse(
                    stage = stage,
                    attempt = 1,
                    response = raw,
                    durationMs = (raw.receivedResponseAtMillis - raw.sentRequestAtMillis).coerceAtLeast(0),
                    bytes = bytes,
                )
            }
            else -> null
        }
        return diagnostics?.toContext() ?: mapOf("stage" to stage)
    }

    /**
     * Delete a recording
     */
    suspend fun deleteRecording(id: String): Result<Unit> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(id)) {
            sampleStore.dismiss()
            Activation.track { sampleDeleted() }
            return@withContext Result.success(Unit)
        }
        try {
            val response = api.deleteRecording(id)
            // 404: already gone, which is what the person asked for. Any other refusal must not look like a delete.
            if (!response.isSuccessful && response.code() != 404) throw HttpException(response)
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Ask a question about a recording
     */
    suspend fun askQuestion(
        recordingId: String,
        question: String
    ): Result<String> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(recordingId)) return@withContext Result.success(SampleMeeting.QA_LOCKED_MESSAGE)
        try {
            val response = api.askQuestion(recordingId, AskQuestionRequest(question, outputLanguage.current()))
            Result.success(response.answer)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Update speaker names for a recording's transcript
     */
    suspend fun updateSpeakerNames(
        recordingId: String,
        speakerNames: Map<String, String>
    ): Result<Transcript> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(recordingId)) return@withContext sampleReadOnly()
        try {
            val response = api.updateSpeakerNames(recordingId, UpdateSpeakerNamesRequest(speakerNames))
            Result.success(response.transcript.toDomain())
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Toggle favorite status for a recording
     */
    suspend fun toggleFavorite(recordingId: String, isFavorite: Boolean): Result<Recording> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(recordingId)) return@withContext sampleReadOnly()
        try {
            val response = api.updateRecording(recordingId, UpdateRecordingRequest(isFavorite = isFavorite))
            Result.success(response.recording.toDomain())
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Rename a recording
     */
    suspend fun renameRecording(recordingId: String, title: String): Result<Recording> = withContext(Dispatchers.IO) {
        if (SampleMeeting.isSample(recordingId)) return@withContext sampleReadOnly()
        try {
            val response = api.updateRecording(recordingId, UpdateRecordingRequest(title = title))
            Result.success(response.recording.toDomain())
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Poll for recording status updates
     */
    fun pollRecordingStatus(recordingId: String, intervalMs: Long = 3000): Flow<Recording> = flow {
        if (SampleMeeting.isSample(recordingId)) {
            emit(SampleMeeting.recording(sampleStore.createdAt()))
            return@flow
        }
        while (true) {
            try {
                val response = api.getRecording(recordingId)
                emit(response.recording.toDomain())

                if (response.recording.status == RecordingStatus.COMPLETED ||
                    response.recording.status == RecordingStatus.FAILED
                ) {
                    break
                }
            } catch (e: Exception) {
                // Continue polling on error
            }
            kotlinx.coroutines.delay(intervalMs)
        }
    }.flowOn(Dispatchers.IO)
}

/** The bundled sample is read-only: it is not a server record, so edits are refused locally. */
private fun <T> sampleReadOnly(): Result<T> =
    Result.failure(UnsupportedOperationException("The sample meeting cannot be edited"))

// Extension functions to convert DTOs to domain models
private fun RecordingDto.toDomain() = Recording(
    id = id,
    title = title ?: "Recording",
    durationSeconds = durationSeconds ?: 0,
    status = when (status) {
        RecordingStatus.PENDING -> com.kreativekoala.summaryai.domain.model.RecordingStatus.PENDING
        RecordingStatus.UPLOADING -> com.kreativekoala.summaryai.domain.model.RecordingStatus.UPLOADING
        RecordingStatus.UPLOADED -> com.kreativekoala.summaryai.domain.model.RecordingStatus.UPLOADED
        RecordingStatus.PROCESSING -> com.kreativekoala.summaryai.domain.model.RecordingStatus.PROCESSING
        RecordingStatus.TRANSCRIBING -> com.kreativekoala.summaryai.domain.model.RecordingStatus.TRANSCRIBING
        RecordingStatus.SUMMARIZING -> com.kreativekoala.summaryai.domain.model.RecordingStatus.SUMMARIZING
        RecordingStatus.COMPLETED -> com.kreativekoala.summaryai.domain.model.RecordingStatus.COMPLETED
        RecordingStatus.FAILED -> com.kreativekoala.summaryai.domain.model.RecordingStatus.FAILED
    },
    audioUrl = audioUrl,
    createdAt = createdAt ?: "",
    isFavorite = isFavorite ?: false,
    recordingType = when (recordingType) {
        RecordingType.GENERAL -> com.kreativekoala.summaryai.domain.model.RecordingType.GENERAL
        RecordingType.MEETING -> com.kreativekoala.summaryai.domain.model.RecordingType.MEETING
        RecordingType.LECTURE -> com.kreativekoala.summaryai.domain.model.RecordingType.LECTURE
        RecordingType.INTERVIEW -> com.kreativekoala.summaryai.domain.model.RecordingType.INTERVIEW
        RecordingType.VOICE_MEMO -> com.kreativekoala.summaryai.domain.model.RecordingType.VOICE_MEMO
        RecordingType.IMPORTED -> com.kreativekoala.summaryai.domain.model.RecordingType.IMPORTED
        null -> null
    },
    meetingId = meetingId,
    tags = tags ?: emptyList(),
    folderId = folderId,
    summaryTemplate = summaryTemplate,
    actionItemTodosAt = actionItemTodosAt
)

private fun GetRecordingResponse.toDomain() = RecordingDetail(
    recording = recording.toDomain().copy(audioUrl = audioUrl ?: recording.audioUrl),
    transcript = transcript?.toDomain(),
    summary = summary?.toDomain()
)

internal fun TranscriptDto.toDomain() = Transcript(
    id = id ?: "",
    fullText = fullText ?: "",
    segments = segments?.map { it.toDomain() } ?: emptyList(),
    language = language,
    wordCount = wordCount ?: 0,
    speakerNames = speakerNames
)

private fun TranscriptSegmentDto.toDomain() = TranscriptSegment(
    startTime = startTime ?: 0.0,
    endTime = endTime ?: 0.0,
    text = text ?: "",
    speaker = speakerLabel,
    speakerIndex = speakerIndex
)

private fun SummaryDto.toDomain() = Summary(
    id = id ?: "",
    shortSummary = shortSummary ?: summary ?: "",
    detailedSummary = detailedSummary,
    keyPoints = keyPoints ?: emptyList(),
    actionItems = actionItems?.mapNotNull { it.title ?: it.task } ?: emptyList(),
    topics = topics ?: emptyList()
)

data class GuestRecording(
    val recording: Recording,
    val summary: Summary?,
    /** ready | processing | too_short | no_speech | failed_upload | failed | unavailable (server summary_status) */
    val summaryStatus: String,
    val expiresAtMs: Long?,
)

sealed class GuestClaim {
    data class Claimed(val recording: Recording) : GuestClaim()
    /** The server no longer has the guest recording: upload the phone's copy instead. */
    object Gone : GuestClaim()
    data class Failed(val error: Throwable) : GuestClaim()
}

internal fun parseIsoMs(iso: String): Long? = runCatching { java.time.Instant.parse(iso).toEpochMilli() }.getOrNull()
