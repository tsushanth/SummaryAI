package com.kreativekoala.summaryai.ui.recording

/**
 * Remembers that a record tap is waiting on the microphone permission dialog, so the grant can start the recording
 * without a second tap. Any answer clears it: a later grant from another button never starts a recording by itself.
 */
class StartAfterGrant {
    private var pending = false

    /** A record tap is about to show the permission dialog. */
    fun request() { pending = true }

    /** The dialog was answered. True when a recording should now start: the answer is a grant and a tap is waiting. */
    fun onPermissionResult(granted: Boolean): Boolean {
        val start = pending && granted
        pending = false
        return start
    }
}
