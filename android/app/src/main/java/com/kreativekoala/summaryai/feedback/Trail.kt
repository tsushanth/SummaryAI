package com.kreativekoala.summaryai.feedback

import com.kreativekoala.enjoy.SessionTrail
import com.kreativekoala.summaryai.util.ApiErrors
import retrofit2.HttpException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.SSLException

/**
 * MeetingMind's glue for RatingKit-Android's [SessionTrail] (owner request 2026-12-29): what the person just did rides on an
 * "Enjoying Meeting Mind?" Yes / No. Action ids, outcomes, short codes and timings only: never a title, transcript or summary
 * text, typed text, an email or a name, and never an exception message (messages can be localized text or carry content).
 *
 * Actions: `record` (duration always 0: a recording's length is not a wait), `upload` (the person's own upload), `upload_auto` (a background retry), `summary` (first time a summary is
 * on screen; duration = upload end to summary shown when this process saw the upload), `bot_join`, `export`.
 * Memory only, like [SessionTrail.record]: no disk, no network.
 */
object Trail {
    const val RECORD = "record"
    const val UPLOAD = "upload"
    const val UPLOAD_AUTO = "upload_auto"
    const val SUMMARY = "summary"
    const val BOT_JOIN = "bot_join"
    const val EXPORT = "export"

    private val CODE_OK = Regex("^[A-Za-z0-9_.:-]{1,40}$")
    private val CODE_CHARS = Regex("[^A-Za-z0-9_.:-]")
    private const val MAX_TRACKED = 50

    /** Context key: length in whole seconds of the recording the last upload / summary wait was for. */
    const val AUDIO_SECONDS_KEY = "last_audio_s"

    private class Uploaded(val atMs: Long, val audioSeconds: Int)

    /** recordingId -> when its upload finished (elapsed ms) and its length, so the summary can say how long it took to arrive. */
    private val uploadedAt = ConcurrentHashMap<String, Uploaded>()
    /** The last action recorded here and the length of its recording in seconds (0 = unknown, or not about a recording). */
    @Volatile private var lastAudio: Pair<String, Int>? = null
    /** Failed recordings already recorded this process (opening one again is not a new failure). */
    private val failedSeen = ConcurrentHashMap.newKeySet<String>()

    /** A short, stable code for [t]: `http_503`, `http_402:BOT_CAP`, `timeout`, `no_host`, `connect`, `ssl`, `io`, or the class name. */
    fun code(t: Throwable?): String {
        if (t == null) return "error"
        val raw = when (t) {
            is HttpException -> {
                val server = runCatching { ApiErrors.parse(t).code }.getOrNull()?.takeIf { CODE_OK.matches(it) }
                if (server != null) "http_${t.code()}:$server" else "http_${t.code()}"
            }
            is SocketTimeoutException -> "timeout"
            is UnknownHostException -> "no_host"
            is ConnectException -> "connect"
            is SSLException -> "ssl"
            is IOException -> "io"
            else -> t.javaClass.simpleName.ifEmpty { "error" }
        }
        return sanitize(raw)
    }

    /** Joins a stage id and a code (`storage_put:http_503`), kept within the 40-char code limit. */
    fun code(stage: String?, t: Throwable?): String =
        if (stage.isNullOrBlank()) code(t) else sanitize("$stage:${code(t)}")

    internal fun sanitize(raw: String): String = raw.replace(CODE_CHARS, "_").take(40).ifEmpty { "error" }

    fun isCancellation(t: Throwable?): Boolean = t is kotlinx.coroutines.CancellationException

    /** Records a finished action from a [Result]-style ending: ok, cancelled (coroutine cancelled) or failed with [code]. */
    fun end(action: String, durationMs: Long, error: Throwable?, code: String? = null, audioSeconds: Int = 0) {
        lastAudio = action to audioSeconds
        when {
            error == null -> SessionTrail.record(action, SessionTrail.OK, durationMs)
            isCancellation(error) -> SessionTrail.record(action, SessionTrail.CANCELLED, durationMs)
            else -> SessionTrail.record(action, SessionTrail.FAILED, durationMs, code ?: code(error))
        }
    }

    /**
     * What rides on an Enjoy answer: [SessionTrail.snapshot] plus, when the last action was an upload or a summary, the
     * recording's length. Those waits grow with the recording, so the wait alone cannot be judged slow or normal.
     */
    fun context(): Map<String, String> {
        val trail = SessionTrail.snapshot()
        // Some actions are recorded straight on SessionTrail; a length from an earlier action must not ride on them.
        val seconds = lastAudio?.takeIf { it.first == trail["last_action"] }?.second ?: 0
        return if (seconds > 0) trail + (AUDIO_SECONDS_KEY to seconds.toString()) else trail
    }

    /** The person's upload of [recordingId] ([audioSeconds] long) finished; the summary clock starts. */
    fun uploadFinished(recordingId: String, audioSeconds: Int, nowMs: Long = android.os.SystemClock.elapsedRealtime()) {
        if (uploadedAt.size >= MAX_TRACKED) uploadedAt.clear()
        uploadedAt[recordingId] = Uploaded(nowMs, audioSeconds)
    }

    /** The finished summary of [recordingId] is on screen for the first time. */
    fun summaryShown(recordingId: String, nowMs: Long = android.os.SystemClock.elapsedRealtime()) {
        lastAudio = SUMMARY to audioSeconds(recordingId)
        SessionTrail.record(SUMMARY, SessionTrail.OK, summaryWaitMs(recordingId, nowMs))
    }

    /** The recording on screen failed to process (transcript / summary never came). Once per recording per process. */
    fun summaryFailed(recordingId: String, nowMs: Long = android.os.SystemClock.elapsedRealtime()) {
        if (!failedSeen.add(recordingId)) return
        if (failedSeen.size > MAX_TRACKED) failedSeen.clear()
        lastAudio = SUMMARY to audioSeconds(recordingId)
        SessionTrail.record(SUMMARY, SessionTrail.FAILED, summaryWaitMs(recordingId, nowMs), "processing_failed")
    }

    /** Upload end to now, or 0 when this process did not see the upload (opened later, or after a restart). */
    internal fun summaryWaitMs(recordingId: String, nowMs: Long): Long =
        uploadedAt.remove(recordingId)?.let { (nowMs - it.atMs).coerceAtLeast(0L) } ?: 0L

    /** Read before [summaryWaitMs], which forgets the upload. 0 when there is no wait to judge. */
    private fun audioSeconds(recordingId: String): Int = uploadedAt[recordingId]?.audioSeconds ?: 0

    internal fun resetForTest() { uploadedAt.clear(); failedSeen.clear(); lastAudio = null }
}
