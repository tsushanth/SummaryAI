package com.kreativekoala.summaryai.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.kreativekoala.summaryai.R

/**
 * Media session service for audio playback.
 *
 * Media3 builds its notification's Play button with PendingIntent.getForegroundService (Android 8+), so a tap on it
 * (shade, a phone maker's media panel, a watch) starts this service with a foreground promise. Media3 calls
 * startForeground only once audio plays; a press that plays nothing got the app killed with
 * ForegroundServiceDidNotStartInTimeException. [onStartCommand] keeps the promise itself before Media3 handles the key
 * (same fix as ReadAloud h-e3e87c38d9).
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null
    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var lastStartId = 0
    private var promotedWithPlaceholder = false

    /** One second after a press: back to an ordinary notification (as after a pause) unless the press started audio. */
    private val demoteIfNotPlaying = Runnable {
        val p = player
        val playing = p != null && PlaybackForeground.staysForegroundAfterPress(p.playWhenReady, p.playbackState)
        if (!playing) {
            if (promotedWithPlaceholder) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            } else {
                // Keep the media notification on screen (as after a pause), detached so stopping the service leaves it.
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
            }
        }
        if (promotedWithPlaceholder) cancelPlaceholder()
        promotedWithPlaceholder = false
        // Nothing loaded: no reason to keep running. stopSelf(startId) leaves a newer start on its way alone.
        if (!playing && (p?.mediaItemCount ?: 0) == 0) stopSelf(lastStartId)
    }

    override fun onCreate() {
        super.onCreate()

        player = ExoPlayer.Builder(this)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                    .build(),
                true // Handle audio focus
            )
            .setHandleAudioBecomingNoisy(true)
            .build()

        mediaSession = MediaSession.Builder(this, player!!)
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        // Keep the promise before Media3 handles the key; while Media3 is already in the foreground it is kept.
        val promoted = PlaybackForeground.startMayRequireForeground(Build.VERSION.SDK_INT, intent?.action) &&
            !isPlaybackOngoing && promoteNow()
        val result = super.onStartCommand(intent, flags, startId)
        if (promoted) {
            // Media3 handles the key on this looper after this method returns; check once it has.
            handler.removeCallbacks(demoteIfNotPlaying)
            handler.postDelayed(demoteIfNotPlaying, PRESS_SETTLE_MS)
        }
        return result
    }

    /**
     * Foreground right away with the media notification already on screen (the one whose Play button was tapped), so
     * nothing visible changes; a text-less placeholder on the playback channel if none is showing.
     */
    private fun promoteNow(): Boolean {
        val nm = getSystemService(NotificationManager::class.java)
        val shown = nm.activeNotifications.firstOrNull { it.id == MEDIA_NOTIFICATION_ID }?.notification
        val notification = shown ?: run {
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, getString(R.string.service_description_playback), NotificationManager.IMPORTANCE_LOW)
                )
            }
            NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setSilent(true)
                .build()
        }
        val id = if (shown != null) MEDIA_NOTIFICATION_ID else PLACEHOLDER_ID
        return try {
            ServiceCompat.startForeground(
                this, id, notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
            )
            promotedWithPlaceholder = shown == null
            true
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException: Android refuses only a plain start, which carries no promise.
            Log.w(TAG, "not promoted for a media button press: ${e.javaClass.simpleName}")
            false
        }
    }

    /** Media3 can detach the placeholder from the service; stopForeground then no longer removes it. */
    private fun cancelPlaceholder() {
        getSystemService(NotificationManager::class.java).cancel(PLACEHOLDER_ID)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player
        if (player?.playWhenReady != true || player.mediaItemCount == 0) {
            // Not a bare stopSelf(): that would also drop a promised start that has not reached onStartCommand yet.
            stopSelf(lastStartId)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(demoteIfNotPlaying)
        if (promotedWithPlaceholder) cancelPlaceholder()
        mediaSession?.run {
            player.release()
            release()
            mediaSession = null
        }
        player = null
        super.onDestroy()
    }

    companion object {
        private const val TAG = "PlaybackService"
        private const val CHANNEL_ID = "playback_channel"
        /** DefaultMediaNotificationProvider's notification id (this app sets no custom provider). */
        internal const val MEDIA_NOTIFICATION_ID = 1001
        internal const val PLACEHOLDER_ID = 4202
        internal const val PRESS_SETTLE_MS = 1_000L
    }
}

/** Pure rules behind [PlaybackService]'s foreground handling, unit tested. */
internal object PlaybackForeground {
    /**
     * A media-button start may carry a foreground promise (Media3's notification Play button, Android 8+). The service
     * cannot tell which start carried it, so every media-button start counts; other starts never do.
     */
    fun startMayRequireForeground(sdkInt: Int, action: String?): Boolean =
        sdkInt >= 26 && action == Intent.ACTION_MEDIA_BUTTON

    /** Media3's own rule for keeping its notification in the foreground. */
    fun staysForegroundAfterPress(playWhenReady: Boolean, playbackState: Int): Boolean =
        playWhenReady && (playbackState == Player.STATE_READY || playbackState == Player.STATE_BUFFERING)
}
