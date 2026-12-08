package com.kreativekoala.summaryai.update

import com.kreativekoala.summaryai.ui.navigation.Screen

/**
 * Where an update prompt (or a restart to finish one) would hurt in MeetingMind. Pure, so it is unit tested; the
 * activity reads the live state and passes it in.
 */
object UpdateInterruptGuard {
    /** Screens where nothing should compete for attention: sign-in, the email step and the live caption view. */
    private val quietRoutes = setOf(Screen.Auth.route, Screen.Onboarding.route, Screen.LiveCaption.route)

    fun canInterrupt(
        /** A recording is running or paused (including a bot-less phone recording). */
        recording: Boolean,
        /** On-device live captions are running. */
        liveCaptions: Boolean,
        /** An AI Coach session is starting, live or reconnecting on a meeting. */
        coachingActive: Boolean,
        /** A phone call is connecting or connected. */
        callActive: Boolean,
        /** The sign-in state is still loading. */
        authLoading: Boolean,
        signedIn: Boolean,
        onboardingDone: Boolean,
        /** The brand-new-user prompt on Record is up (first recording not started yet). */
        firstRunActive: Boolean,
        route: String?,
    ): Boolean {
        if (recording || liveCaptions || coachingActive || callActive) return false
        if (authLoading || !signedIn || !onboardingDone || firstRunActive) return false
        if (route != null && route in quietRoutes) return false
        return true
    }
}
