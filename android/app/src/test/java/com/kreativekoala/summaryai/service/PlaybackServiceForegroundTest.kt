package com.kreativekoala.summaryai.service

import android.app.Application
import android.content.Intent
import android.os.Looper
import android.view.KeyEvent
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

/** A start with a foreground promise must reach startForeground even when no audio ever plays. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PlaybackServiceForegroundTest {

    private val controller = Robolectric.buildService(PlaybackService::class.java).create()
    private val service = controller.get()
    private val shadow = shadowOf(service)

    private val playButton = Intent(Intent.ACTION_MEDIA_BUTTON)
        .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY))

    @After fun tearDown() { controller.destroy() }

    @Test fun playWithNothingLoadedEntersTheForegroundAtOnce() {
        service.onStartCommand(playButton, 0, 1)

        assertEquals(PlaybackService.PLACEHOLDER_ID, shadow.lastForegroundNotificationId)
        assertNotNull(shadow.lastForegroundNotification)
        assertFalse(shadow.isStoppedBySelf)
    }

    @Test fun placeholderGoesAwayWhenNothingPlays() {
        service.onStartCommand(playButton, 0, 1)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(PlaybackService.PLACEHOLDER_MS))

        assertTrue(shadow.isForegroundStopped)
        assertTrue(shadow.isStoppedBySelf)
        assertEquals(1, shadow.stopSelfId)
    }

    @Test fun swipingTheAppAwayStopsOnlyDeliveredStarts() {
        service.onStartCommand(playButton, 0, 7)
        service.onTaskRemoved(null)

        assertEquals(7, shadow.stopSelfId)
    }

    @Test fun systemRestartDoesNotEnterTheForeground() {
        service.onStartCommand(null, 0, 1)

        assertNull(shadow.lastForegroundNotification)
    }
}
