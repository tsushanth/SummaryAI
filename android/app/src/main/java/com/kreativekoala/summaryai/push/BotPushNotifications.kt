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

    /** This month's bot minutes: a join refused at the limit, or 80% used (backend pushNotifications.ts). */
    const val TYPE_ALLOWANCE = "bot_allowance"
    const val KIND_REFUSED = "refused"
    const val KIND_WARN80 = "warn80"
    /** MainActivity opens the bot plan offer. The value is the notification's kind (refused | warn80). */
    const val EXTRA_OPEN_BOT_PLAN = "com.kreativekoala.summaryai.extra.OPEN_BOT_PLAN"
    /** How the bot plan was opened from the notification: "upgrade" (the button) or "body" (the notification itself). */
    const val EXTRA_BOT_PLAN_VIA = "com.kreativekoala.summaryai.extra.BOT_PLAN_VIA"
    /** The notification to take down when its Upgrade button opened the app (a button tap does not auto-cancel). */
    const val EXTRA_NOTIFICATION_ID = "com.kreativekoala.summaryai.extra.NOTIFICATION_ID"
    const val VIA_UPGRADE = "upgrade"
    const val VIA_BODY = "body"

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

    /** A parsed bot-allowance push. Null from [parseAllowance] when the message cannot be shown as sent. */
    sealed interface AllowancePush {
        val kind: String
        val month: String

        data class Refused(val meetingLabel: String, override val month: String) : AllowancePush {
            override val kind get() = KIND_REFUSED
        }

        data class Warn80(val usedMinutes: Int, val limitMinutes: Int, override val month: String) : AllowancePush {
            override val kind get() = KIND_WARN80
        }
    }

    /**
     * Reads a bot_allowance message. Null (nothing shown) for an unknown kind, a refusal without a meeting name (the server
     * always sends one; there is no wording without it), or minutes that are not whole numbers with a positive limit.
     */
    fun parseAllowance(data: Map<String, String>): AllowancePush? {
        if (data["type"] != TYPE_ALLOWANCE) return null
        val month = data["month"].orEmpty().trim()
        return when (data["kind"]) {
            KIND_REFUSED -> data["meeting_label"]?.trim()?.takeIf { it.isNotEmpty() }?.let { AllowancePush.Refused(it, month) }
            KIND_WARN80 -> {
                val used = data["used_minutes"]?.trim()?.toIntOrNull()
                val limit = data["limit_minutes"]?.trim()?.toIntOrNull()
                if (used == null || limit == null || used < 0 || limit <= 0) null else AllowancePush.Warn80(used, limit, month)
            }
            else -> null
        }
    }

    /** One notification per kind per month: a second push of the same kind in the same month replaces the first. */
    fun allowanceNotificationId(push: AllowancePush): Int = "$TYPE_ALLOWANCE:${push.kind}:${push.month}".hashCode()

    /** The body's string resource and its format arguments. */
    fun allowanceBodyRes(push: AllowancePush): Pair<Int, Array<Any>> = when (push) {
        is AllowancePush.Refused -> R.string.bot_allowance_refused_body to arrayOf(push.meetingLabel)
        is AllowancePush.Warn80 -> R.string.bot_allowance_warn80_body to arrayOf(push.usedMinutes, push.limitMinutes)
    }

    fun allowanceBody(context: Context, push: AllowancePush): String {
        val (res, args) = allowanceBodyRes(push)
        return context.getString(res, *args)
    }

    /** The intent that opens the bot plan offer from the notification. */
    fun openBotPlanIntent(context: Context, push: AllowancePush, via: String, notificationId: Int): Intent =
        Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_OPEN_BOT_PLAN, push.kind)
            putExtra(EXTRA_BOT_PLAN_VIA, via)
            putExtra(EXTRA_NOTIFICATION_ID, notificationId)
        }

    /** Shows a bot-allowance notification. Returns the kind shown, or null when nothing was shown. */
    fun showAllowance(context: Context, data: Map<String, String>): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return null
        val push = parseAllowance(data) ?: return null
        ensureChannel(context)
        val id = allowanceNotificationId(push)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        // Distinct request codes, so the body and the button keep their own extras.
        val onBody = PendingIntent.getActivity(context, id, openBotPlanIntent(context, push, VIA_BODY, id), flags)
        val onUpgrade = PendingIntent.getActivity(context, id + 1, openBotPlanIntent(context, push, VIA_UPGRADE, id), flags)
        val body = allowanceBody(context, push)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(context.getString(R.string.bot_push_channel_name))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setAutoCancel(true)
            .setContentIntent(onBody)
            .addAction(0, context.getString(R.string.bot_allowance_upgrade), onUpgrade)
            .build()
        return try {
            NotificationManagerCompat.from(context).notify(id, notification)
            push.kind
        } catch (_: SecurityException) {
            null // Permission withdrawn between the check and the post.
        }
    }
}
