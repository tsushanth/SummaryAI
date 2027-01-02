package com.kreativekoala.summaryai.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.firebase.analytics.FirebaseAnalytics
import com.kreativekoala.summaryai.MainActivity
import com.kreativekoala.summaryai.R

/**
 * "Your meeting summary is ready" / "\"{meeting title}\": summary and action items are in. Tap to read." (owner-approved
 * 2026-12-25). The server pushes type summary_ready (backend/src/services/pushNotifications.ts notifySummaryReady) when a
 * recording's summary is stored; the text is built here, in the app's language. Not shown while the app is on screen, without
 * permission, or with the Settings switch off. Tap opens the recording.
 * Events (Firebase Analytics): notif_shown / notif_opened {kind}, notif_permission {result, source}, notif_setting. No titles.
 */
object SummaryPushNotifications {
    const val TYPE = "summary_ready"
    const val KIND = "summary_ready"
    const val CHANNEL_ID = "summary_ready"
    const val EXTRA_NOTIF_KIND = "com.kreativekoala.summaryai.extra.NOTIF_KIND"
    private const val PREFS = "summary_push"
    private const val KEY_ON = "enabled"
    private const val KEY_ASKED = "permission_asked_after_first_submit"

    fun isOn(c: Context): Boolean = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ON, true)

    fun setOn(c: Context, on: Boolean) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ON, on).apply()
        log(c, "notif_setting", "kind" to KIND, "enabled" to if (on) "1" else "0")
    }

    private fun appInForeground(): Boolean = try {
        ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    } catch (_: Throwable) {
        true
    }

    private fun permitted(c: Context): Boolean =
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(c).areNotificationsEnabled()

    /** Pure rule, unit tested. */
    fun shouldShow(switchOn: Boolean, appVisible: Boolean, permitted: Boolean, label: String?): Boolean =
        switchOn && !appVisible && permitted && !label.isNullOrBlank()

    fun show(c: Context, data: Map<String, String>) {
        try {
            val label = data["meeting_label"]?.trim()
            if (!shouldShow(isOn(c), appInForeground(), permitted(c), label)) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                c.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, c.getString(R.string.summary_push_title), NotificationManager.IMPORTANCE_DEFAULT)
                )
            }
            val recordingId = data["recording_id"].orEmpty()
            val open = Intent(c, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                if (recordingId.isNotBlank()) putExtra(BotPushNotifications.EXTRA_OPEN_RECORDING, recordingId)
                putExtra(EXTRA_NOTIF_KIND, KIND)
            }
            val id = ("summary:$recordingId").hashCode()
            val pending = PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val body = c.getString(R.string.summary_push_body, label)
            val n = NotificationCompat.Builder(c, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(c.getString(R.string.summary_push_title))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(pending)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .build()
            NotificationManagerCompat.from(c).notify(id, n)
            log(c, "notif_shown", "kind" to KIND)
        } catch (_: SecurityException) {
        } catch (_: Throwable) {
        }
    }

    /** MainActivity, for a fresh launch and onNewIntent: logs notif_opened once per tap. */
    fun onLaunchIntent(c: Context, intent: Intent?) {
        val kind = intent?.getStringExtra(EXTRA_NOTIF_KIND) ?: return
        intent.removeExtra(EXTRA_NOTIF_KIND)
        if (kind == KIND) log(c, "notif_opened", "kind" to KIND)
    }

    /** Android 13+: the permission is asked once after the first upload or recording is sent, if Join meeting never asked. */
    fun shouldAskAfterSubmit(c: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ASKED, false)

    fun markAsked(c: Context) { c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ASKED, true).apply() }

    fun permissionResult(c: Context, granted: Boolean, source: String) =
        log(c, "notif_permission", "result" to if (granted) "granted" else "denied", "source" to source)

    private fun log(c: Context, name: String, vararg params: Pair<String, String>) {
        try {
            val b = Bundle()
            params.forEach { (k, v) -> b.putString(k, v) }
            FirebaseAnalytics.getInstance(c.applicationContext).logEvent(name, b)
        } catch (_: Throwable) { }
    }
}
