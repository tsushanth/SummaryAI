package com.kreativekoala.summaryai.screens

import androidx.lifecycle.SavedStateHandle
import com.kreativekoala.summaryai.data.api.coaching.CoachingApi
import com.kreativekoala.summaryai.data.auth.SessionEvents
import com.kreativekoala.summaryai.data.preferences.ThemePreferences
import com.kreativekoala.summaryai.data.repository.AttendeeRecapRepository
import com.kreativekoala.summaryai.data.repository.CalendarRepository
import com.kreativekoala.summaryai.data.repository.CoachingRepository
import com.kreativekoala.summaryai.data.repository.IntegrationsRepository
import com.kreativekoala.summaryai.data.repository.IntelligenceRepository
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.data.repository.OrganizeRepository
import com.kreativekoala.summaryai.data.repository.StatsRepository
import com.kreativekoala.summaryai.data.repository.VoiceAssistantRepository
import com.kreativekoala.summaryai.push.PushTokenRegistrar
import com.kreativekoala.summaryai.service.AuthService
import com.kreativekoala.summaryai.service.FileImporter
import com.kreativekoala.summaryai.service.LiveSpeechRecognizer
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import com.kreativekoala.summaryai.ui.coaching.ActiveCoachingSession
import com.kreativekoala.summaryai.ui.intelligence.DefaultTemplateViewModel
import com.kreativekoala.summaryai.ui.onboarding.FirstRunState
import com.kreativekoala.summaryai.ui.recording.RecordingViewModel
import com.kreativekoala.summaryai.ui.recordings.RecordingDetailViewModel
import com.kreativekoala.summaryai.ui.recordings.RecordingsListViewModel
import com.kreativekoala.summaryai.ui.settings.AttendeeRecapViewModel
import com.kreativekoala.summaryai.ui.settings.SettingsViewModel
import com.kreativekoala.summaryai.ui.settings.VoiceAssistantViewModel
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.gotrue.Auth
import io.github.jan.supabase.gotrue.MemoryCodeVerifierCache
import io.github.jan.supabase.gotrue.MemorySessionManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.emptyFlow
import com.kreativekoala.summaryai.util.OutputLanguageSource
import java.io.IOException
import java.lang.reflect.Proxy

/** The app's real view models for the key screens, built on [TestGraph]'s fakes (no Hilt, no network). */
object ScreenBuilders {
    fun home(g: TestGraph) = RecordingsListViewModel(
        g.context, g.recordingsRepository, OrganizeRepository(g.fake.api), StatsRepository(g.fake.api), g.tokenManager,
    )

    fun recorder(g: TestGraph, firstRun: Boolean = false): RecordingViewModel {
        // The recording service is a Hilt service that cannot start under Robolectric: the screen stays unbound, as it
        // is for the moment before the service answers on a phone (not recording, nothing uploading).
        org.robolectric.Shadows.shadowOf(g.app).declareComponentUnbindable(
            android.content.ComponentName(g.app, com.kreativekoala.summaryai.service.AudioRecordingService::class.java)
        )
        return RecordingViewModel(
            g.context,
            g.tokenManager,
            LiveSpeechRecognizer(g.context, g.preferences),
            FirstRunState(FakeSharedPreferences()).apply { if (firstRun) begin() },
            FileImporter(g.context, g.tokenManager),
        )
    }

    fun detail(g: TestGraph, recordingId: String): RecordingDetailViewModel {
        val coachingApi = Proxy.newProxyInstance(CoachingApi::class.java.classLoader, arrayOf(CoachingApi::class.java)) { _, m, _ ->
            throw IOException("coaching ${m.name} not used here")
        } as CoachingApi
        val coaching = ActiveCoachingSession(CoachingRepository(coachingApi, OutputLanguageSource { null }), CoroutineScope(SupervisorJob() + Dispatchers.Default), emptyFlow())
        return RecordingDetailViewModel(
            SavedStateHandle(mapOf("recordingId" to recordingId)),
            g.recordingsRepository, IntegrationsRepository(g.fake.api), MeetingsRepository(g.fake.api), coaching, g.context,
        )
    }

    /** Settings' view models: a signed-out Supabase client (so no account card) and the real nested sections. */
    class SettingsVms(
        val settings: SettingsViewModel,
        val voice: VoiceAssistantViewModel,
        val recap: AttendeeRecapViewModel,
        val template: DefaultTemplateViewModel,
    )

    fun settings(g: TestGraph): SettingsVms {
        val supabase = createSupabaseClient(supabaseUrl = "https://example.invalid", supabaseKey = "sb_publishable_test_key") {
            install(Auth) {
                sessionManager = MemorySessionManager()
                codeVerifierCache = MemoryCodeVerifierCache()
                enableLifecycleCallbacks = false
            }
        }
        val auth = AuthService(g.context, g.tokenManager, g.preferences, g.fake.api, supabase, SessionEvents()) { PushTokenRegistrar(g.fake.api) }
        return SettingsVms(
            SettingsViewModel(g.context, auth, CalendarRepository(g.fake.api), ThemePreferences(g.context)),
            VoiceAssistantViewModel(VoiceAssistantRepository(g.fake.api)),
            AttendeeRecapViewModel(AttendeeRecapRepository(g.fake.api)),
            DefaultTemplateViewModel(IntelligenceRepository(g.fake.api)),
        )
    }
}

/** SettingsScreen as NavGraph shows it, with the nested sections on [vms]. */
@androidx.compose.runtime.Composable
fun TestSettingsScreen(vms: ScreenBuilders.SettingsVms, onCalendarClick: () -> Unit = {}, onSignOut: () -> Unit = {}) =
    com.kreativekoala.summaryai.ui.settings.SettingsScreen(
        viewModel = vms.settings,
        onCalendarClick = onCalendarClick,
        onSignOut = onSignOut,
        voiceAssistantSection = { com.kreativekoala.summaryai.ui.settings.VoiceAssistantSection(vms.voice) },
        attendeeRecapSection = { com.kreativekoala.summaryai.ui.settings.AttendeeRecapSection(vms.recap) },
        defaultTemplateSection = { com.kreativekoala.summaryai.ui.intelligence.DefaultSummaryTemplateSection(vms.template) },
    )
