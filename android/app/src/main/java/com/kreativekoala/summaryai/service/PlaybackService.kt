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
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.kreativekoala.summaryai.R

/**
 * Media session service for audio playback.
 *
 * The Play button of a Media3 notification starts this service with a foreground promise, but Media3 calls
 * startForeground only once audio plays. If it never does (nothing loaded, audio focus refused), Android kills the app,
 * so [onStartCommand] keeps the promise itself with a placeholder notification.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null
    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var lastStartId = 0
    private val dropPlaceholder = Runnable {
        val playing = isPlaybackOngoing // Media3's own notification then holds the foreground
        if (!playing) ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        cancelPlaceholder()
        if (!playing &&player?.mediaItemCount == 0) stopSelf(lastStartId)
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
        // A null intent is a system restart, which carries no promise. While Media3 is in the foreground it is already kept.
        if (intent != null && !isPlaybackOngoing) {
            showPlaceholder()
            handler.removeCallbacks(dropPlaceholder)
            handler.postDelayed(dropPlaceholder, PLACEHOLDER_MS)
        }
        return super.onStartCommand(intent, flags, startId)
    }

    private fun showPlaceholder() {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.service_description_playback), NotificationManager.IMPORTANCE_LOW)
        )
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(getString(R.string.app_name))
            .build()
        try {
            ServiceCompat.startForeground(
                this, PLACEHOLDER_ID, notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
            )
        } catch (e: Exception) {
            // A plain background start may not enter the foreground; it made no promise either.
            Log.w(TAG, "could not enter the foreground: ${e.javaClass.simpleName}")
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
            // Not a bare stopSelf(): that would also cancel a promised start that has not been delivered yet.
            stopSelf(lastStartId)
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(dropPlaceholder)
        cancelPlaceholder()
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
        // Not Media3's id (1001), so dropping the placeholder never removes a paused player's notification.
        internal const val PLACEHOLDER_ID = 4202
        internal const val PLACEHOLDER_MS = 2_000L
    }
}
