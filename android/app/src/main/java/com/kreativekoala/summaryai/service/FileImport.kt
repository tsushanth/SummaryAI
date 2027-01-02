package com.kreativekoala.summaryai.service

import android.content.Context
import android.content.Intent
import android.content.res.AssetFileDescriptor
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.service.activation.RecordSteps
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.File
import java.io.FileDescriptor
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

private const val TAG = "FileImport"

/**
 * "Upload an audio or video file" (owner 2026-12-28). A file picked with the system picker (no storage permission) or
 * shared from another app is put in [AudioRecordingService.recordingsDir] as a pending recording, with its sidecar, and
 * then sent by the same upload as a recording made in the app: same create / storage PUT / complete, same processing,
 * summary and push, same foreground-service upload, list Retry and automatic retry.
 *
 * Audio files are copied as they are (the server stores every audio file under .m4a and its speech services read the
 * container from the bytes: webm and mp3 uploads from the web app complete). A video's audio track is copied into an
 * audio-only file with MediaExtractor + MediaMuxer, without re-encoding; a track the muxer cannot hold sends the video
 * file itself.
 *
 * Data: nothing new leaves the phone. The file's audio goes to the server exactly like a recording; the title is the
 * file's name unless one was typed. The upload_chosen counts carry only fixed words and a length bucket.
 */
object FileImportRules {
    /** Backend createRecordingSchema: MAX_RECORDING_DURATION_SECONDS and MAX_AUDIO_FILE_SIZE_MB. */
    const val MAX_SECONDS = 14_400
    const val MAX_BYTES = 2048L * 1024 * 1024
    const val MAX_HOURS = MAX_SECONDS / 3600
    /** Free space left on the phone after the copy, so the app itself keeps working. */
    const val SPACE_MARGIN_BYTES = 100L * 1024 * 1024

    enum class Refusal(val code: String) { TOO_BIG("too_big"), UNREADABLE("unreadable"), NO_SPACE("no_space") }

    /** Null when the file may be sent. Unknown length or size is not refused (the server checks again). */
    fun check(durationSeconds: Int?, sizeBytes: Long?): Refusal? = when {
        durationSeconds != null && durationSeconds > MAX_SECONDS -> Refusal.TOO_BIG
        sizeBytes != null && sizeBytes > MAX_BYTES -> Refusal.TOO_BIG
        else -> null
    }

    fun seconds(durationMs: Long?): Int? = durationMs?.takeIf { it > 0 }?.let { ((it + 999) / 1000).toInt() }

    fun isVideo(mime: String?): Boolean = mime?.lowercase()?.startsWith("video/") == true

    /** The muxer format that holds this audio track without re-encoding, or null (the original file is sent). */
    fun muxerFormatFor(trackMime: String): Int? = when (trackMime.lowercase()) {
        MediaFormat.MIMETYPE_AUDIO_AAC -> MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4
        MediaFormat.MIMETYPE_AUDIO_AMR_NB, MediaFormat.MIMETYPE_AUDIO_AMR_WB -> MediaMuxer.OutputFormat.MUXER_OUTPUT_3GPP
        MediaFormat.MIMETYPE_AUDIO_OPUS, MediaFormat.MIMETYPE_AUDIO_VORBIS -> MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM
        else -> null
    }

    fun contentTypeForMuxer(format: Int): String = when (format) {
        MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM -> "audio/webm"
        MediaMuxer.OutputFormat.MUXER_OUTPUT_3GPP -> "audio/3gpp"
        else -> "audio/mp4"
    }

    /** What the server is told the file is. Unknown or odd types are sent as the app's own recordings are. */
    fun contentTypeFor(mime: String?): String {
        val m = mime?.lowercase()?.trim().orEmpty()
        return if (Regex("^(audio|video)/[a-z0-9.+-]{1,40}$").matches(m)) m else "audio/mp4"
    }

    /** The file's name without its extension, as the recording title. */
    fun titleFrom(displayName: String?): String? = displayName
        ?.substringAfterLast('/')
        ?.let { if (it.contains('.') && !it.startsWith('.')) it.substringBeforeLast('.') else it }
        ?.replace('_', ' ')
        ?.trim()
        ?.take(255)
        ?.takeIf { it.isNotBlank() }

    /**
     * One `upload_chosen` row in activation_events (the web app sends the same name when a file is chosen), with a fixed
     * step: file_picked | file_refused | file_unreadable | file_ready | file_upload_start_failed. Props are fixed words,
     * booleans and a length bucket; never the file name, title or size.
     */
    const val EVENT = "upload_chosen"

    fun event(step: String, vararg props: Pair<String, Any>) = RecordSteps.track(EVENT, "step" to step, *props)

    /** The file's name and size as its app reports them; either may be unknown. */
    data class Details(val displayName: String? = null, val size: Long? = null)

    sealed class Source {
        /** The app that has the file does not let this app read it (no grant, or the grant already ended). */
        object NoAccess : Source()
        object Unopenable : Source()
        class Open(val input: InputStream, val details: Details) : Source()
    }

    /**
     * Opens the file before anything else reads it. A share's read access ends when the screen it was shared to
     * closes (Back to the sharing app while the file is prepared), and a stream opened before that keeps reading, so
     * the copy no longer fails with a SecurityException. The name and size are extras: when they cannot be read
     * (SecurityException or anything else) the file is still sent, named by the app and checked by the server.
     */
    fun openSource(open: () -> InputStream?, details: () -> Details): Source {
        val input = try {
            open()
        } catch (e: SecurityException) {
            return Source.NoAccess
        } catch (e: java.io.FileNotFoundException) {
            // openInputStream reports a file it cannot open by throwing this, not by returning null.
            return Source.Unopenable
        } ?: return Source.Unopenable
        val d = try {
            details()
        } catch (e: Exception) {
            Details()
        }
        return Source.Open(input, d)
    }

    /**
     * Runs [shared], which reads the already opened file [fd], then puts [fd] back where it was: everything that reads
     * it (length, a video's audio track, the copy) moves the same position. A file that cannot be rewound (a pipe from
     * a cloud app) is left untouched for the copy, and [separate] opens the file again instead.
     */
    fun <T> readAndRewind(fd: FileDescriptor, shared: () -> T, separate: () -> T): T {
        val channel = FileInputStream(fd).channel // not closed: that would close fd
        val start = try {
            channel.position()
        } catch (e: IOException) {
            return separate()
        }
        return try {
            shared()
        } finally {
            channel.position(start)
        }
    }

    /** Length bucket for the counts (never the exact length of someone's file). */
    fun lengthBucket(seconds: Int?): String = when {
        seconds == null -> "unknown"
        seconds < 30 -> "under_30s"
        seconds < 600 -> "under_10m"
        seconds < 3600 -> "under_1h"
        seconds <= MAX_SECONDS -> "under_4h"
        else -> "over_4h"
    }
}

/** A picked or shared file, ready in the recordings folder. */
data class PreparedImport(
    val file: File,
    val title: String,
    val durationSeconds: Int,
    val contentType: String,
)

/**
 * [attempt] numbers each pick or share. Every Record screen (a share can open a second one in the sharing app's task)
 * acts once on each finished attempt, and never on one that finished before it was created.
 */
sealed class ImportState {
    abstract val attempt: Long
    object Idle : ImportState() { override val attempt = 0L }
    data class Preparing(override val attempt: Long) : ImportState()
    data class Refused(override val attempt: Long, val reason: FileImportRules.Refusal) : ImportState()
    /** Ready and handed to the upload service (or kept on the phone for a guest). */
    data class Ready(override val attempt: Long, val prepared: PreparedImport, val guest: Boolean) : ImportState()
}

/** Shared files that arrived before the Record screen could take them (MainActivity, ACTION_SEND). */
object SharedFileInbox {
    private val _uri = MutableStateFlow<Uri?>(null)
    val uri: StateFlow<Uri?> = _uri.asStateFlow()

    fun offer(intent: Intent?): Boolean {
        if (intent?.action != Intent.ACTION_SEND) return false
        val type = intent.type?.lowercase() ?: return false
        if (!type.startsWith("audio/") && !type.startsWith("video/")) return false
        val uri = androidx.core.content.IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) ?: return false
        _uri.value = uri
        return true
    }

    fun take(): Uri? = _uri.value.also { _uri.value = null }
}

@Singleton
class FileImporter @Inject constructor(
    @ApplicationContext private val context: Context,
    private val tokenManager: TokenManager,
) {
    /** Not the screen's scope: leaving the Record screen mid-copy must not leave half a file and no upload. */
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    private val _state = MutableStateFlow<ImportState>(ImportState.Idle)
    val state: StateFlow<ImportState> = _state.asStateFlow()

    private val attempts = java.util.concurrent.atomic.AtomicLong(0)

    /** The newest attempt so far; a Record screen created now ignores it and everything before it. */
    fun lastAttempt(): Long = attempts.get()

    /** [source] is picker | share. [typedTitle] wins over the file's name when not blank. */
    fun import(uri: Uri, typedTitle: String, source: String) {
        if (_state.value is ImportState.Preparing) return
        val attempt = attempts.incrementAndGet()
        _state.value = ImportState.Preparing(attempt)
        scope.launch {
            val outcome = runCatching { prepare(uri, typedTitle, source, attempt) }.getOrElse { e ->
                Log.w(TAG, "Import failed: ${e.javaClass.simpleName}")
                com.kreativekoala.summaryai.FailureReporter.failure(
                    flow = "file_import",
                    t = e,
                    message = "File import failed: ${e.javaClass.simpleName}", // i18n-ok: failure report, not shown
                )
                FileImportRules.event("file_unreadable", "source" to source, "why" to "error")
                ImportState.Refused(attempt, FileImportRules.Refusal.UNREADABLE)
            }
            if (outcome is ImportState.Ready && !outcome.guest) startUpload(outcome.prepared)
            _state.value = outcome
        }
    }

    private fun queryDetails(uri: Uri): FileImportRules.Details {
        var displayName: String? = null
        var size: Long? = null
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 && !c.isNull(it) }?.let { displayName = c.getString(it) }
                c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let { size = c.getLong(it) }
            }
        }
        return FileImportRules.Details(displayName, size)
    }

    private fun prepare(uri: Uri, typedTitle: String, source: String, attempt: Long): ImportState {
        var descriptor: AssetFileDescriptor? = null
        val open = { openDescriptor(uri)?.let { (afd, input) -> descriptor = afd; input } }
        return when (val opened = FileImportRules.openSource(open, { queryDetails(uri) })) {
            FileImportRules.Source.NoAccess, FileImportRules.Source.Unopenable -> {
                val why = if (opened === FileImportRules.Source.NoAccess) "no_access" else "open"
                FileImportRules.event("file_unreadable", "source" to source, "why" to why)
                ImportState.Refused(attempt, FileImportRules.Refusal.UNREADABLE)
            }
            is FileImportRules.Source.Open -> opened.input.use { input ->
                prepareOpen(uri, descriptor!!, input, opened.details, typedTitle, source, attempt)
            }
        }
    }

    /** What openInputStream does, keeping the descriptor; closing the stream closes it. */
    private fun openDescriptor(uri: Uri): Pair<AssetFileDescriptor, InputStream>? {
        val afd = context.contentResolver.openAssetFileDescriptor(uri, "r") ?: return null
        return try {
            afd to afd.createInputStream()
        } catch (e: IOException) {
            runCatching { afd.close() }
            throw FileNotFoundException("Unable to create stream") // i18n-ok: exception text, not shown
        }
    }

    private fun prepareOpen(
        uri: Uri,
        descriptor: AssetFileDescriptor,
        input: InputStream,
        details: FileImportRules.Details,
        typedTitle: String,
        source: String,
        attempt: Long,
    ): ImportState {
        val resolver = context.contentResolver
        val displayName = details.displayName
        val size = details.size
        val mime = runCatching { resolver.getType(uri) }.getOrNull()
        val video = FileImportRules.isVideo(mime)
        val kind = if (video) "video" else "audio"
        val durationMs = FileImportRules.readAndRewind(
            descriptor.fileDescriptor,
            shared = { readDurationMs { it.setDataSourceFrom(descriptor) } },
            separate = { readDurationMs { it.setDataSource(context, uri) } },
        )
        val seconds = FileImportRules.seconds(durationMs)
        val bucket = FileImportRules.lengthBucket(seconds)
        FileImportRules.event("file_picked", "source" to source, "kind" to kind, "length" to bucket)

        // A video's own size says nothing about its audio track, which is what is sent: only its length is checked here.
        FileImportRules.check(seconds, if (video) null else size)?.let {
            FileImportRules.event("file_refused", "source" to source, "kind" to kind, "why" to it.code, "length" to bucket)
            return ImportState.Refused(attempt, it)
        }
        val dir = AudioRecordingService.recordingsDir(context)

        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        // Written as .part: the pending-uploads list only offers .m4a files, so a half-copied file is never offered.
        val part = File(dir, "import_$stamp.part")
        var contentType = FileImportRules.contentTypeFor(mime)
        var how = "copy"
        if (video) {
            val muxed = FileImportRules.readAndRewind(
                descriptor.fileDescriptor,
                shared = { runCatching { extractAudio(part) { it.setDataSource(descriptor) } } },
                separate = { runCatching { extractAudio(part) { it.setDataSource(context, uri, null) } } },
            ).onFailure {
                Log.w(TAG, "Audio extraction failed: ${it.javaClass.simpleName}")
                part.delete()
            }.getOrNull()
            when (muxed) {
                is Extracted.NoAudio -> {
                    part.delete()
                    FileImportRules.event("file_unreadable", "source" to source, "kind" to kind, "why" to "no_audio")
                    return ImportState.Refused(attempt, FileImportRules.Refusal.UNREADABLE)
                }
                is Extracted.Done -> { contentType = muxed.contentType; how = "extract" }
                // Track the muxer cannot hold (or a muxer error): the speech services read video containers, send it whole.
                is Extracted.Unsupported, null -> { how = "original" }
            }
        }
        if (how != "extract") {
            if (video) FileImportRules.check(null, size)?.let {
                FileImportRules.event("file_refused", "source" to source, "kind" to kind, "why" to it.code, "length" to bucket)
                return ImportState.Refused(attempt, it)
            }
            if (size != null && dir.usableSpace - size < FileImportRules.SPACE_MARGIN_BYTES) {
                FileImportRules.event("file_refused", "source" to source, "kind" to kind, "why" to "no_space")
                return ImportState.Refused(attempt, FileImportRules.Refusal.NO_SPACE)
            }
            // The stream opened first (openSource): it still reads if the share's access ended meanwhile.
            try {
                part.outputStream().use { input.copyTo(it, 256 * 1024) }
            } catch (e: Exception) {
                part.delete()
                throw e
            }
        }
        if (part.length() <= 0L) {
            part.delete()
            FileImportRules.event("file_unreadable", "source" to source, "kind" to kind, "why" to "empty")
            return ImportState.Refused(attempt, FileImportRules.Refusal.UNREADABLE)
        }
        FileImportRules.check(null, part.length())?.let {
            part.delete()
            FileImportRules.event("file_refused", "source" to source, "kind" to kind, "why" to it.code, "length" to bucket)
            return ImportState.Refused(attempt, it)
        }

        val title = typedTitle.trim().ifBlank { null } ?: FileImportRules.titleFrom(displayName)
            ?: context.getString(com.kreativekoala.summaryai.R.string.untitled_recording)
        val duration = seconds ?: 0
        val file = File(dir, "import_$stamp.m4a")
        val owner = tokenManager.userId
        val guest = owner == null
        // Sidecar first, then the rename: the file is never on the list without its owner and title.
        PendingUploadMeta(
            title = title,
            durationSeconds = duration,
            owner = owner,
            guest = guest,
            contentType = contentType,
            imported = true,
            // Due for an automatic upload if the system refuses to start the upload now (app in the background).
            retryAutomatically = !guest,
        ).writeFor(file)
        if (!part.renameTo(file)) {
            part.delete()
            PendingUploadMeta.fileFor(file).delete()
            FileImportRules.event("file_unreadable", "source" to source, "kind" to kind, "why" to "rename")
            return ImportState.Refused(attempt, FileImportRules.Refusal.UNREADABLE)
        }
        FileImportRules.event("file_ready", "source" to source, "kind" to kind, "how" to how, "length" to bucket, "guest" to guest)
        return ImportState.Ready(attempt, PreparedImport(file, title, duration, contentType), guest)
    }

    private fun startUpload(prepared: PreparedImport) {
        // Taken for this upload now, so the recordings list's automatic retry cannot send it a second time meanwhile.
        AudioRecordingService.busyFiles.uploading = prepared.file
        val intent = Intent(context, AudioRecordingService::class.java).apply {
            action = AudioRecordingService.ACTION_UPLOAD
            putExtra(AudioRecordingService.EXTRA_FILE_PATH, prepared.file.absolutePath)
            putExtra(AudioRecordingService.EXTRA_TITLE, prepared.title)
            putExtra(AudioRecordingService.EXTRA_DURATION, prepared.durationSeconds)
        }
        runCatching { context.startForegroundService(intent) }.onFailure {
            // Still due for an automatic upload (sidecar above): the recordings list sends it later, or Retry there.
            AudioRecordingService.busyFiles.finishedUploading(prepared.file)
            FileImportRules.event("file_upload_start_failed")
        }
    }

    private fun MediaMetadataRetriever.setDataSourceFrom(afd: AssetFileDescriptor) {
        if (afd.declaredLength < 0) setDataSource(afd.fileDescriptor)
        else setDataSource(afd.fileDescriptor, afd.startOffset, afd.declaredLength)
    }

    private fun readDurationMs(setSource: (MediaMetadataRetriever) -> Unit): Long? {
        val r = MediaMetadataRetriever()
        return try {
            setSource(r)
            r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        } catch (e: Exception) {
            null
        } finally {
            runCatching { r.release() }
        }
    }

    private sealed class Extracted {
        object NoAudio : Extracted()
        object Unsupported : Extracted()
        data class Done(val contentType: String) : Extracted()
    }

    /** Copies the first audio track of the file given by [setSource] into [out] as it is (no re-encoding). */
    private fun extractAudio(out: File, setSource: (MediaExtractor) -> Unit): Extracted {
        val extractor = MediaExtractor()
        try {
            setSource(extractor)
            val track = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: return Extracted.NoAudio
            val format = extractor.getTrackFormat(track)
            val muxerFormat = FileImportRules.muxerFormatFor(format.getString(MediaFormat.KEY_MIME)!!) ?: return Extracted.Unsupported
            extractor.selectTrack(track)
            val muxer = MediaMuxer(out.absolutePath, muxerFormat)
            var started = false
            try {
                val outTrack = muxer.addTrack(format)
                muxer.start()
                started = true
                val bufferSize = if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                    format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE).coerceAtLeast(64 * 1024)
                } else 1024 * 1024
                val buffer = ByteBuffer.allocate(bufferSize)
                val info = MediaCodec.BufferInfo()
                while (true) {
                    val n = extractor.readSampleData(buffer, 0)
                    if (n < 0) break
                    info.offset = 0
                    info.size = n
                    info.presentationTimeUs = extractor.sampleTime
                    info.flags = if (extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                    muxer.writeSampleData(outTrack, buffer, info)
                    extractor.advance()
                }
                // Throws when nothing usable was written: the caller then sends the original file.
                muxer.stop()
                started = false
            } finally {
                if (started) runCatching { muxer.stop() }
                runCatching { muxer.release() }
            }
            return Extracted.Done(FileImportRules.contentTypeForMuxer(muxerFormat))
        } finally {
            runCatching { extractor.release() }
        }
    }
}
