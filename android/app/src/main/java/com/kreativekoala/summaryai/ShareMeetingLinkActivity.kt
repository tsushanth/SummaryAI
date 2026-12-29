package com.kreativekoala.summaryai

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/**
 * The share-sheet target for a meeting link ("Share" in Meet, Zoom, Teams, a browser or a chat). It shows nothing: it
 * hands the shared text to the app's own task (not the sharing app's), where Join Meeting opens with the link filled in.
 */
class ShareMeetingLinkActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val text = intent?.takeIf { it.action == Intent.ACTION_SEND }?.getCharSequenceExtra(Intent.EXTRA_TEXT)
        if (text != null) {
            startActivity(
                Intent(this, MainActivity::class.java)
                    .setAction(MainActivity.ACTION_JOIN_SHARED_LINK)
                    .putExtra(MainActivity.EXTRA_SHARED_TEXT, text.toString())
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            )
        }
        finish()
    }

    companion object {
        /** The app's own share sheets (summary text, public link) must not offer the app itself as a target. */
        fun withoutSelf(chooser: Intent, context: android.content.Context): Intent =
            chooser.putExtra(
                Intent.EXTRA_EXCLUDE_COMPONENTS,
                arrayOf(android.content.ComponentName(context, ShareMeetingLinkActivity::class.java)),
            )
    }
}
