package com.kreativekoala.summaryai.update

import com.kreativekoala.summaryai.ui.navigation.Screen
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateInterruptGuardTest {
    private fun can(
        recording: Boolean = false,
        liveCaptions: Boolean = false,
        coachingActive: Boolean = false,
        callActive: Boolean = false,
        authLoading: Boolean = false,
        signedIn: Boolean = true,
        onboardingDone: Boolean = true,
        firstRunActive: Boolean = false,
        route: String? = Screen.Recordings.route,
    ) = UpdateInterruptGuard.canInterrupt(
        recording, liveCaptions, coachingActive, callActive, authLoading, signedIn, onboardingDone, firstRunActive, route
    )

    @Test fun idleSignedInUserCanBeInterrupted() = assertTrue(can())

    @Test fun recordingBlocks() = assertFalse(can(recording = true))

    @Test fun liveCaptionsBlock() = assertFalse(can(liveCaptions = true))

    @Test fun coachingSessionBlocks() = assertFalse(can(coachingActive = true))

    @Test fun phoneCallBlocks() = assertFalse(can(callActive = true))

    @Test fun signInStillLoadingBlocks() = assertFalse(can(authLoading = true))

    @Test fun signedOutBlocks() = assertFalse(can(signedIn = false))

    @Test fun notOnboardedBlocks() = assertFalse(can(onboardingDone = false))

    @Test fun firstRunPromptBlocks() = assertFalse(can(firstRunActive = true))

    @Test fun signInScreenBlocks() = assertFalse(can(route = Screen.Auth.route))

    @Test fun emailStepBlocks() = assertFalse(can(route = Screen.Onboarding.route))

    @Test fun liveCaptionScreenBlocks() = assertFalse(can(route = Screen.LiveCaption.route))

    @Test fun recordTabWhileIdleDoesNotBlock() = assertTrue(can(route = Screen.Recording.route))

    @Test fun unknownRouteDoesNotBlock() = assertTrue(can(route = null))
}
