package com.kreativekoala.summaryai.service

import retrofit2.HttpException
import java.io.File
import java.io.IOException

/**
 * The sidecar next to a recording that is not uploaded yet (`recording_x.meta`, one `key=value` per line).
 *
 * The owner is written when the recording starts. Released builds (up to 1.7.15) wrote no owner: their sidecar has only
 * the title and length, if there is one at all. Such a recording is offered to whoever is signed in, as before, because
 * hiding it could keep it from the person who made it. It is never sent automatically and never given an owner by
 * guesswork.
 */
internal data class PendingUploadMeta(
    val title: String? = null,
    val durationSeconds: Int = 0,
    /** Account that recorded it. Only this account is offered the recording and only to it is it ever uploaded. */
    val owner: String? = null,
    /** True after a failure that left no audio on the server and may succeed later. */
    val retryAutomatically: Boolean = false,
    val automaticAttempts: Int = 0,
    val lastFailureMs: Long = 0,
    /** Sent with every attempt to upload this file, so the server keeps one row for it. Made at the first attempt. */
    val clientRecordingId: String? = null,
    /**
     * Recorded before the person had an account (record-first, 2026-12-25). Never uploaded while it is a guest recording:
     * it waits on the phone until they sign up at "Get summary", then gets their account as owner and is sent.
     */
    val guest: Boolean = false,
) {
    /** False for another account's recording. True when no owner was recorded (see above). */
    fun mayBeSentBy(userId: String?): Boolean = !guest && (owner == null || owner == userId)

    fun writeFor(audio: File) {
        runCatching { fileFor(audio).writeText(encode()) }
    }

    private fun encode(): String = buildString {
        title?.let { append("title=").append(it.replace('\n', ' ').replace('\r', ' ')).append('\n') }
        append("duration=").append(durationSeconds).append('\n')
        owner?.let { append("owner=").append(it).append('\n') }
        append("auto_retry=").append(retryAutomatically).append('\n')
        append("auto_attempts=").append(automaticAttempts).append('\n')
        append("last_failure=").append(lastFailureMs).append('\n')
        clientRecordingId?.let { append("client_id=").append(it).append('\n') }
        if (guest) append("guest=true\n")
    }

    companion object {
        fun fileFor(audio: File): File = File(audio.parentFile, audio.nameWithoutExtension + ".meta")

        fun read(audio: File): PendingUploadMeta {
            val values = runCatching { fileFor(audio).readLines() }.getOrDefault(emptyList())
                .filter { '=' in it }
                .associate { it.substringBefore('=') to it.substringAfter('=') }
            return PendingUploadMeta(
                title = values["title"],
                durationSeconds = values["duration"]?.toIntOrNull() ?: 0,
                owner = values["owner"],
                retryAutomatically = values["auto_retry"] == "true",
                automaticAttempts = values["auto_attempts"]?.toIntOrNull() ?: 0,
                lastFailureMs = values["last_failure"]?.toLongOrNull() ?: 0,
                clientRecordingId = values["client_id"],
                guest = values["guest"] == "true",
            )
        }
    }
}

/** Of [this] recording files, those [userId] may see and send. The others stay on disk for their owner. */
internal fun List<File>.offeredTo(userId: String?): List<File> = filter { PendingUploadMeta.read(it).mayBeSentBy(userId) }

/** When a recording whose upload failed is sent again without the user tapping Retry. */
internal object AutomaticUploadRetry {
    const val MAX_ATTEMPTS = 3
    const val MIN_GAP_MS = 10 * 60_000L

    /**
     * True when the audio did not reach the server and the same upload may work later: the failure was while creating the
     * recording or sending the file, and was a network error or a server error. A failure of the last step
     * ("complete") is excluded because the server has the audio and finishes it itself; sending it again would make a
     * second copy.
     *
     * [putStatus] is the HTTP status of the last storage PUT attempt, null when it got no response.
     */
    fun worthRetrying(stage: String, error: Throwable, putStatus: Int?): Boolean {
        if (stage != "create" && stage != "storage_put") return false
        val status = (error as? HttpException)?.code() ?: putStatus.takeIf { stage == "storage_put" }
        return if (status != null) status >= 500 || status == 408 || status == 429 else error is IOException
    }

    /**
     * Takes the first of the [pending] files that [userId] may send now and counts the attempt, or null. The sidecar is
     * rewritten before the upload starts, so the same file cannot be taken twice. [Claim.undo] puts it back when the
     * upload could not be started.
     */
    fun claim(pending: List<File>, userId: String?, nowMs: Long): Claim? {
        if (userId == null) return null
        for (file in pending) {
            val meta = PendingUploadMeta.read(file)
            val due = meta.retryAutomatically && meta.owner == userId &&
                meta.automaticAttempts < MAX_ATTEMPTS && nowMs - meta.lastFailureMs >= MIN_GAP_MS
            if (!due) continue
            val claimed = meta.copy(retryAutomatically = false, automaticAttempts = meta.automaticAttempts + 1)
            claimed.writeFor(file)
            return Claim(file, claimed, before = meta)
        }
        return null
    }

    class Claim(val file: File, val meta: PendingUploadMeta, private val before: PendingUploadMeta) {
        fun undo() = before.writeFor(file)
    }
}
