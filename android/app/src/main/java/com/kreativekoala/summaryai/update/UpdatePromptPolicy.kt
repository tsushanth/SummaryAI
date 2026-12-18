package com.kreativekoala.summaryai.update

/**
 * Decides whether to offer the Google Play in-app update (flexible) right now. Pure, so the rules are unit tested
 * without Play or a device. [InAppUpdateManager] gathers the facts and acts on the answer.
 */
object UpdatePromptPolicy {
    /** Installer package name of the Play Store. Internal app sharing and the test tracks install through it too. */
    const val PLAY_INSTALLER = "com.android.vending"

    /** A newer build must have been out this many days (as Play reports it for this device) before we ask. */
    const val MIN_STALENESS_DAYS = 2

    /** One version is offered at most once in this window. */
    const val REPROMPT_WINDOW_MILLIS = 7L * 24 * 60 * 60 * 1000

    /**
     * @param installerIsPlay the app was installed by the Play Store (in-app updates exist only for those installs).
     * @param updateAvailable Play reports a newer version for this install.
     * @param flexibleAllowed Play allows the flexible type for that update.
     * @param stalenessDays days since the update reached this device's Play, or null when Play does not say.
     * @param versionCode the version code that would be installed (the available one).
     * @param lastPromptedVersion the version code we last asked about, 0 if never.
     * @param lastPromptedAtMillis when we last asked, 0 if never.
     * @param canInterrupt false while a prompt would hurt (recording, live session, call, onboarding).
     */
    fun shouldPrompt(
        installerIsPlay: Boolean,
        updateAvailable: Boolean,
        flexibleAllowed: Boolean,
        stalenessDays: Int?,
        versionCode: Int,
        lastPromptedVersion: Int,
        lastPromptedAtMillis: Long,
        nowMillis: Long,
        canInterrupt: Boolean = true,
    ): Boolean {
        if (!installerIsPlay) return false
        if (!updateAvailable || !flexibleAllowed) return false
        if (stalenessDays != null && stalenessDays < MIN_STALENESS_DAYS) return false
        if (promptedRecently(versionCode, lastPromptedVersion, lastPromptedAtMillis, nowMillis)) return false
        return canInterrupt
    }

    /**
     * True when this version was already offered less than a week ago. A clock that moved back (now before the last
     * prompt) counts as not recent, so a wrong clock cannot silence the prompt for long.
     */
    private fun promptedRecently(versionCode: Int, lastVersion: Int, lastAt: Long, now: Long): Boolean {
        if (lastVersion != versionCode || lastAt <= 0L) return false
        val elapsed = now - lastAt
        return elapsed in 0 until REPROMPT_WINDOW_MILLIS
    }
}
