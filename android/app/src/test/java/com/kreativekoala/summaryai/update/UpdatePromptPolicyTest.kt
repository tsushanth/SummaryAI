package com.kreativekoala.summaryai.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePromptPolicyTest {
    private val day = 24L * 60 * 60 * 1000
    private val now = 1_800_000_000_000L

    /** A case where every rule passes; each test changes one input. */
    private fun ask(
        installerIsPlay: Boolean = true,
        updateAvailable: Boolean = true,
        flexibleAllowed: Boolean = true,
        stalenessDays: Int? = 3,
        versionCode: Int = 79,
        lastPromptedVersion: Int = 0,
        lastPromptedAtMillis: Long = 0L,
        nowMillis: Long = now,
        canInterrupt: Boolean = true,
    ) = UpdatePromptPolicy.shouldPrompt(
        installerIsPlay, updateAvailable, flexibleAllowed, stalenessDays, versionCode,
        lastPromptedVersion, lastPromptedAtMillis, nowMillis, canInterrupt,
    )

    @Test fun promptsWhenEveryRulePasses() = assertTrue(ask())

    @Test fun canInterruptDefaultsToTrue() = assertTrue(
        UpdatePromptPolicy.shouldPrompt(true, true, true, 3, 79, 0, 0L, now)
    )

    @Test fun notFromPlayNeverPrompts() = assertFalse(ask(installerIsPlay = false))

    @Test fun noUpdateAvailableNeverPrompts() = assertFalse(ask(updateAvailable = false))

    @Test fun flexibleNotAllowedNeverPrompts() = assertFalse(ask(flexibleAllowed = false))

    @Test fun updateOneDayOldWaits() = assertFalse(ask(stalenessDays = 1))

    @Test fun updateJustPublishedWaits() = assertFalse(ask(stalenessDays = 0))

    @Test fun updateTwoDaysOldPrompts() = assertTrue(ask(stalenessDays = 2))

    @Test fun unknownStalenessPrompts() = assertTrue(ask(stalenessDays = null))

    @Test fun sameVersionAskedYesterdayWaits() =
        assertFalse(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now - day))

    @Test fun sameVersionAskedJustNowWaits() =
        assertFalse(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now))

    @Test fun sameVersionAskedSixDaysAgoWaits() =
        assertFalse(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now - 6 * day))

    @Test fun sameVersionAskedSevenDaysAgoPromptsAgain() =
        assertTrue(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now - 7 * day))

    @Test fun sameVersionAskedLongAgoPromptsAgain() =
        assertTrue(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now - 30 * day))

    @Test fun newerVersionPromptsEvenIfAnOlderOneWasAskedToday() =
        assertTrue(ask(versionCode = 80, lastPromptedVersion = 79, lastPromptedAtMillis = now - 1000))

    @Test fun neverPromptedBefore() = assertTrue(ask(lastPromptedVersion = 0, lastPromptedAtMillis = 0L))

    @Test fun clockMovedBackDoesNotSilenceThePrompt() =
        assertTrue(ask(lastPromptedVersion = 79, lastPromptedAtMillis = now + 3 * day))

    @Test fun cannotInterruptNeverPrompts() = assertFalse(ask(canInterrupt = false))

    @Test fun cannotInterruptBeatsAnOtherwiseDuePrompt() =
        assertFalse(ask(stalenessDays = null, lastPromptedVersion = 70, lastPromptedAtMillis = now - 30 * day, canInterrupt = false))

    @Test fun immediateUpdatesAreOffByDefault() {
        assertFalse(InAppUpdateManager.IMMEDIATE_ENABLED)
        assertTrue(InAppUpdateManager.IMMEDIATE_MIN_PRIORITY >= 4)
    }
}
