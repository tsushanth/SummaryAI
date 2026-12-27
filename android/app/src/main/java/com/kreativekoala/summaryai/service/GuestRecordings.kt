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

    internal fun claimAll(files: List<File>, userId: String): List<File> = files.onEach { f ->
        PendingUploadMeta.read(f).copy(
            owner = userId,
            guest = false,
            retryAutomatically = true,
            automaticAttempts = 0,
            lastFailureMs = 0,
        ).writeFor(f)
    }
}
