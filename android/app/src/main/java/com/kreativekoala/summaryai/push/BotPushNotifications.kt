package com.kreativekoala.summaryai.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.kreativekoala.summaryai.MainActivity
import com.kreativekoala.summaryai.R

/**
 * Notifications the server pushes about the meeting bot (backend/src/services/pushNotifications.ts). The messages are
 * data-only, so the text is built here in the user's language. Keep the data keys in step with the backend.
 */
object BotPushNotifications {
    const val CHANNEL_ID = "meeting_bot"
    const val TYPE_WAITING_ROOM = "bot_waiting_room"
    /** MainActivity opens this recording (the meeting's bot recording, where the bot status card is). */
    const val EXTRA_OPEN_RECORDING = "com.kreativekoala.summaryai.extra.OPEN_RECORDING"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.bot_push_channel_name), NotificationManager.IMPORTANCE_HIGH)
        manager.createNotificationChannel(channel)
    }

    /** The text of the waiting-room notification: names the meeting when the server sent a name. */
    fun waitingRoomBody(context: Context, meetingLabel: String?): String =
        if (meetingLabel.isNullOrBlank()) context.getString(R.string.bot_push_waiting_body_generic)
        else context.getString(R.string.bot_push_waiting_body, meetingLabel.trim())

    fun showWaitingRoom(context: Context, data: Map<String, String>) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        ensureChannel(context)
        val recordingId = data["recording_id"].orEmpty()
        val open = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (recordingId.isNotBlank()) putExtra(EXTRA_OPEN_RECORDING, recordingId)
        }
        val key = data["bot_run_id"] ?: recordingId
        val pending = PendingIntent.getActivity(
            context, key.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val body = waitingRoomBody(context, data["meeting_label"])
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(context.getString(R.string.bot_push_waiting_title))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(key.hashCode(), notification)
        } catch (_: SecurityException) {
            // Permission withdrawn between the check and the post.
        }
    }
}
