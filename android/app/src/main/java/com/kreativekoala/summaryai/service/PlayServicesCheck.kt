package com.kreativekoala.summaryai.service

import android.app.Activity
import android.content.Context
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability

/**
 * Google sign-in needs Google Play services. Status 12500 reached the failure inbox from a Huawei on Android 8.1 and a
 * Pixel 6 Pro (Dec 2026): Play services missing, out of date or disabled all end in that same bare code.
 *
 * Before the Google picker opens, [beforeGoogleSignIn] asks Play services for its state:
 *  - available: the picker opens as before.
 *  - out of date / disabled / updating (user-resolvable): Google's own dialog asks the person to update or enable it
 *    (system text, nothing new from the app), and the failure is reported with the status.
 *  - missing for good (no Google services on the phone): the picker still opens so Google gives its own answer, and the
 *    failure report carries the status, so the inbox tells "no Play services" from a configuration problem.
 */
object PlayServicesCheck {
    /** Play services status code (ConnectionResult), or -1 when it cannot be read. */
    fun status(context: Context): Int = try {
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
    } catch (t: Throwable) {
        -1
    }

    /** True when the Google picker should open now; false when Google's resolution dialog was shown instead. */
    fun beforeGoogleSignIn(activity: Activity?, report: (status: Int, resolvable: Boolean) -> Unit): Boolean {
        val context = activity ?: return true
        val code = status(context)
        if (code == ConnectionResult.SUCCESS) return true
        val api = GoogleApiAvailability.getInstance()
        val resolvable = code >= 0 && runCatching { api.isUserResolvableError(code) }.getOrDefault(false)
        report(code, resolvable)
        if (!resolvable) return true
        return !runCatching { api.showErrorDialogFragment(activity, code, REQUEST_CODE) }.getOrDefault(false)
    }

    private const val REQUEST_CODE = 9_120
}
