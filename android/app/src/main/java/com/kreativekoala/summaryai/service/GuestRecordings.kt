package com.kreativekoala.summaryai.service

import android.content.Context
import java.io.File

/**
 * Record-first (owner 2026-12-25: 18 of 59 new users left at the sign-up screen). A fresh install records before it has an
 * account; the recording stays in [AudioRecordingService.recordingsDir] with a guest sidecar ([PendingUploadMeta.guest])
 * and is never uploaded while it is a guest recording. "Get summary" asks for sign-up; after it, [claim] gives the
 * recordings to the new account and the newest one is uploaded.
 *
 * Data: no new data leaves the phone. Before sign-up the audio, title and length stay on the phone only; after sign-up the
 * recording is uploaded exactly as any signed-in recording is.
 */
object GuestRecordings {
    /** Guest recordings on disk that are not being written right now, newest first. */
    fun list(context: Context): List<File> = guestAmong(
        AudioRecordingService.recordingsDir(context).listFiles { f -> f.isFile && f.name.endsWith(".m4a") }?.toList() ?: emptyList(),
        AudioRecordingService.busyFiles.recording,
    )

    internal fun guestAmong(files: List<File>, recording: File?): List<File> = files
        .filter { it != recording && it.length() > 0 && PendingUploadMeta.read(it).guest }
        .sortedByDescending { it.lastModified() }

    /**
     * Gives every guest recording to [userId] (owner set, guest mark removed) and returns them newest first. Each is also
     * marked due for an automatic upload, so a recording whose upload never started (the app was closed or killed between
     * sign-up and the upload) is sent by the next automatic retry. The file is deleted only after the server confirms the
     * upload ([AudioRecordingService.startUpload]).
     *
     * Called right after sign-up from the Record screen, and on every signed-in visit to the recordings list, which picks
     * up guest recordings left behind when the app died during or just after sign-up.
     */
    fun claim(context: Context, userId: String): List<File> = claimAll(list(context), userId)

    /**
     * The server gives no summary under [SUMMARY_MIN_SECONDS], so such a recording is not handed to the account: it would
     * only sit in the list as "didn't upload" with Retry. It stays on the phone as a guest recording (a known length of 0
     * means the length was never written, e.g. after a crash, and is claimed as before).
     */
    internal fun tooShortForSummary(meta: PendingUploadMeta): Boolean = meta.durationSeconds in 1 until SUMMARY_MIN_SECONDS

    /** Guest recordings that [claim] leaves on the phone because they are too short for a summary. */
    fun keptLocal(context: Context): Int = list(context).count { tooShortForSummary(PendingUploadMeta.read(it)) }

    const val SUMMARY_MIN_SECONDS = 30

    internal fun claimAll(files: List<File>, userId: String): List<File> = files.filter { f ->
        !tooShortForSummary(PendingUploadMeta.read(f))
    }.onEach { f ->
        PendingUploadMeta.read(f).copy(
            owner = userId,
            guest = false,
            retryAutomatically = true,
            automaticAttempts = 0,
            lastFailureMs = 0,
        ).writeFor(f)
    }
}
