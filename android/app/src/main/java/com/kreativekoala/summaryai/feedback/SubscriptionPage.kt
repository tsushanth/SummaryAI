package com.kreativekoala.summaryai.feedback

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Opens Google Play's subscription page for this app (where the user manages or cancels). When the page really opened,
 * the exit question ("Why are you cancelling?") is armed and shows when the user comes back to the app (ExitFeedback).
 */
object SubscriptionPage {
    fun url(packageName: String): String =
        "https://play.google.com/store/account/subscriptions?package=" + Uri.encode(packageName)

    /** Runs [start]; calls [onOpened] only if it did not throw (the page opened). Returns whether it opened. */
    internal fun openThen(start: () -> Unit, onOpened: () -> Unit): Boolean {
        val opened = runCatching(start).isSuccess
        if (opened) onOpened()
        return opened
    }

    fun open(context: Context): Boolean = openThen(
        start = {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url(context.packageName)))
                    .apply { if (context !is android.app.Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            )
        },
        onOpened = { ExitFeedback.onSubscriptionPageOpened(context) },
    )
}
