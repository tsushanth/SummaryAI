package com.kreativekoala.summaryai.ui.components

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.core.app.ActivityCompat
import com.kreativekoala.summaryai.FailureReporter
import com.kreativekoala.summaryai.util.appLocaleContext

/**
 * Every tap must visibly do something (owner rule 2026-12-29: "can't just be unresponsive anywhere in the app"). This is
 * the one place a tap that could not do its job says so: a short message in the app's language, and, for cases that
 * should not happen, a report to [FailureReporter]. Toasts draw above sheets and dialogs, where a screen's snackbar
 * would be hidden.
 */
object TapFeedback {
    /** A short message in the app's language. */
    fun show(context: Context, @StringRes res: Int) {
        val text = runCatching { appLocaleContext(context).getString(res) }.getOrNull() ?: return
        show(context, text)
    }

    fun show(context: Context, text: String) {
        runCatching { Toast.makeText(context, text, Toast.LENGTH_LONG).show() }
    }

    /**
     * Starts [intent]. When no app on the phone can open it, shows [missingRes] and reports it under [flow].
     * Returns whether it opened.
     */
    fun startOrExplain(context: Context, intent: Intent, @StringRes missingRes: Int, flow: String): Boolean = try {
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        true
    } catch (e: ActivityNotFoundException) {
        show(context, missingRes)
        FailureReporter.failure(flow, e, message = "No app for ${intent.action}") // i18n-ok: failure report, never shown
        false
    } catch (e: SecurityException) {
        show(context, missingRes)
        FailureReporter.failure(flow, e, message = "Intent refused: ${intent.action}") // i18n-ok: failure report, never shown
        false
    }

    /** Opens a web page in the browser, or explains that nothing can open it. */
    fun openLink(context: Context, url: String, @StringRes missingRes: Int, flow: String): Boolean =
        startOrExplain(context, Intent(Intent.ACTION_VIEW, Uri.parse(url)), missingRes, flow)

    /** This app's page in system Settings (where a blocked permission is turned back on). Returns whether it opened. */
    fun openAppSettings(context: Context): Boolean = runCatching {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }.isSuccess

    /**
     * True when a permission request was refused and Android will not show its dialog again ("Don't ask again", or a
     * second refusal on Android 11+): asking again does nothing, so the person must be told to use Settings.
     */
    internal fun refusedForGood(granted: Boolean, showRationale: Boolean): Boolean = !granted && !showRationale

    /** [refusedForGood] for [permission] right after its request answered [granted]. False when there is no activity. */
    fun permissionRefusedForGood(context: Context, permission: String, granted: Boolean): Boolean {
        val activity = context.findActivity() ?: return false
        val rationale = runCatching { ActivityCompat.shouldShowRequestPermissionRationale(activity, permission) }.getOrDefault(true)
        return refusedForGood(granted, rationale)
    }

    private tailrec fun Context.findActivity(): Activity? = when (this) {
        is Activity -> this
        is android.content.ContextWrapper -> baseContext?.findActivity()
        else -> null
    }
}
