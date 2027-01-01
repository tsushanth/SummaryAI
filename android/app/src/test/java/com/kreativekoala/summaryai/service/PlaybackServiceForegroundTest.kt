package com.kreativekoala.summaryai.service

import android.app.Application
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Looper
import android.view.KeyEvent
import androidx.media3.common.Player
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * ReadAloud h-e3e87c38d9 pattern: Media3's notification Play button starts the service with a foreground promise, and
 * Media3 keeps it only if audio plays. A media-button start must reach startForeground even when nothing plays.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PlaybackServiceForegroundTest {

    private val controller = Robolectric.buildService(PlaybackService::class.java).create()
    private val service = controller.get()
    private val shadow = shadowOf(service)
    private val notifications = service.getSystemService(NotificationManager::class.java)

    private val playButton = Intent(Intent.ACTION_MEDIA_BUTTON)
        .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY))

    @After fun tearDown() { controller.destroy() }

    private fun settle() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(PlaybackService.PRESS_SETTLE_MS))

    @Test fun playWithNothingLoadedEntersTheForegroundAtOnce() {
        service.onStartCommand(playButton, 0, 1)

        assertEquals(PlaybackService.PLACEHOLDER_ID, shadow.lastForegroundNotificationId)
        assertNotNull(shadow.lastForegroundNotification)
        assertFalse(shadow.isStoppedBySelf)
    }

    @Test fun pressReusesTheMediaNotificationAlreadyShown() {
        val shown = androidx.core.app.NotificationCompat.Builder(service, "x").setSmallIcon(android.R.drawable.ic_media_play).build()
        notifications.notify(PlaybackService.MEDIA_NOTIFICATION_ID, shown)
        service.onStartCommand(playButton, 0, 1)

        assertEquals(PlaybackService.MEDIA_NOTIFICATION_ID, shadow.lastForegroundNotificationId)
        settle()
        assertTrue(shadow.isForegroundStopped)
        // Detached, not removed: the media notification is Media3's to update or take down (here Media3 itself cancels it,
        // because this test session has no media items).
        assertFalse(shadow.isLastForegroundNotificationAttached)
    }

    @Test fun placeholderGoesAwayWhenNothingPlays() {
        service.onStartCommand(playButton, 0, 1)
        settle()

        assertTrue(shadow.isForegroundStopped)
        assertTrue(shadow.isStoppedBySelf)
        assertEquals(1, shadow.stopSelfId)
    }

    @Test fun detachedPlaceholderIsCancelledWhenNothingPlays() {
        service.onStartCommand(playButton, 0, 1)
        detachPlaceholder()
        settle()

        assertNull(shadowOf(notifications).getNotification(PlaybackService.PLACEHOLDER_ID))
    }

    @Test fun detachedPlaceholderIsCancelledOnDestroy() {
        service.onStartCommand(playButton, 0, 1)
        detachPlaceholder()
        service.onDestroy()

        assertNull(shadowOf(notifications).getNotification(PlaybackService.PLACEHOLDER_ID))
    }

    /** What Media3 does when it posts its own notification without playing: the placeholder stays in the shade. */
    private fun detachPlaceholder() {
        val placeholder = shadow.lastForegroundNotification
        service.stopForeground(Service.STOP_FOREGROUND_DETACH)
        notifications.notify(PlaybackService.PLACEHOLDER_ID, placeholder)
    }

    @Test fun swipingTheAppAwayStopsOnlyDeliveredStarts() {
        service.onStartCommand(playButton, 0, 7)
        service.onTaskRemoved(null)

        assertEquals(7, shadow.stopSelfId)
    }

    @Test fun startsWithoutAMediaButtonDoNotEnterTheForeground() {
        service.onStartCommand(null, 0, 1)
        service.onStartCommand(Intent("androidx.media3.session.MediaSessionService"), 0, 2)

        assertNull(shadow.lastForegroundNotification)
    }

    @Test fun rules() {
        assertTrue(PlaybackForeground.startMayRequireForeground(26, Intent.ACTION_MEDIA_BUTTON))
        assertFalse(PlaybackForeground.startMayRequireForeground(25, Intent.ACTION_MEDIA_BUTTON))
        assertFalse(PlaybackForeground.startMayRequireForeground(35, null))
        assertTrue(PlaybackForeground.staysForegroundAfterPress(true, Player.STATE_READY))
        assertTrue(PlaybackForeground.staysForegroundAfterPress(true, Player.STATE_BUFFERING))
        assertFalse(PlaybackForeground.staysForegroundAfterPress(true, Player.STATE_IDLE))
        assertFalse(PlaybackForeground.staysForegroundAfterPress(true, Player.STATE_ENDED))
        assertFalse(PlaybackForeground.staysForegroundAfterPress(false, Player.STATE_READY))
    }
}
