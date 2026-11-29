package com.kreativekoala.summaryai.data.local

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.kreativekoala.summaryai.data.LanguageSeed
import com.kreativekoala.summaryai.data.MeetingLanguages
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

/**
 * DataStore preferences manager for app settings
 */
@Singleton
class PreferencesManager @Inject constructor(
    private val dataStore: DataStore<Preferences>
) {
    companion object {
        private val KEY_HAS_COMPLETED_ONBOARDING = booleanPreferencesKey("has_completed_onboarding")
        private val KEY_LAST_SYNC_TIME = stringPreferencesKey("last_sync_time")
        private val KEY_PREFERRED_LANGUAGE = stringPreferencesKey("preferred_language")
        private val KEY_MEETING_LANGUAGE = stringPreferencesKey("meeting_transcription_language")
        private val KEY_MEETING_LANGUAGE_SOURCE = stringPreferencesKey("meeting_transcription_language_source")
        private val KEY_LANGUAGE_CATALOG_CACHE = stringPreferencesKey("transcription_languages_cache")
        private val KEY_LAST_JOINED_LANGUAGE = stringPreferencesKey("last_joined_meeting_language")
        private val KEY_AUTO_JOIN_MEETINGS = booleanPreferencesKey("auto_join_meetings")
        private val KEY_NOTIFICATION_ENABLED = booleanPreferencesKey("notification_enabled")
        private val KEY_DARK_MODE = stringPreferencesKey("dark_mode") // "system", "light", "dark"
    }

    // Onboarding
    val hasCompletedOnboarding: Flow<Boolean> = dataStore.data.map { preferences ->
        preferences[KEY_HAS_COMPLETED_ONBOARDING] ?: false
    }

    suspend fun setOnboardingCompleted(completed: Boolean) {
        dataStore.edit { preferences ->
            preferences[KEY_HAS_COMPLETED_ONBOARDING] = completed
        }
    }

    // Last sync time
    val lastSyncTime: Flow<String?> = dataStore.data.map { preferences ->
        preferences[KEY_LAST_SYNC_TIME]
    }

    suspend fun setLastSyncTime(time: String) {
        dataStore.edit { preferences ->
            preferences[KEY_LAST_SYNC_TIME] = time
        }
    }

    // Preferred language
    val preferredLanguage: Flow<String> = dataStore.data.map { preferences ->
        preferences[KEY_PREFERRED_LANGUAGE] ?: "auto"
    }

    suspend fun setPreferredLanguage(language: String) {
        dataStore.edit { preferences ->
            preferences[KEY_PREFERRED_LANGUAGE] = language
        }
    }

    // Default transcription language for meetings ("auto" or a primary subtag), remembered
    // from the last choice on Join Meeting.
    val meetingLanguage: Flow<String> = dataStore.data.map { preferences ->
        MeetingLanguages.normalize(preferences[KEY_MEETING_LANGUAGE])
    }

    /**
     * Stores the language. [source] ([LanguageSeed.SOURCE_USER] or [LanguageSeed.SOURCE_SEED]) says whether a person
     * chose it or the app seeded it from the phone language; null leaves the recorded source as it is.
     */
    suspend fun setMeetingLanguage(language: String, source: String? = null) {
        dataStore.edit { preferences ->
            preferences[KEY_MEETING_LANGUAGE] = MeetingLanguages.normalize(language)
            if (source != null) preferences[KEY_MEETING_LANGUAGE_SOURCE] = source
        }
    }

    /** The stored picker value with its source, or null when it was never written (picker untouched on this device). */
    suspend fun meetingLanguageStored(): LanguageSeed.Stored? {
        val preferences = dataStore.data.first()
        val value = preferences[KEY_MEETING_LANGUAGE] ?: return null
        return LanguageSeed.Stored(MeetingLanguages.normalize(value), preferences[KEY_MEETING_LANGUAGE_SOURCE])
    }

    // Last good GET /api/meetings/transcription-languages body, so the picker has the full list offline.
    suspend fun languageCatalogCache(): String? = dataStore.data.first()[KEY_LANGUAGE_CATALOG_CACHE]

    suspend fun setLanguageCatalogCache(json: String) {
        dataStore.edit { preferences -> preferences[KEY_LANGUAGE_CATALOG_CACHE] = json }
    }

    // Language a meeting was last started or switched to from this device, so the live screen can
    // show it when the backend does not report one. Stored as "meetingId|language".
    suspend fun setLastMeetingLanguage(meetingId: String, language: String) {
        dataStore.edit { preferences ->
            preferences[KEY_LAST_JOINED_LANGUAGE] = "$meetingId|${MeetingLanguages.normalize(language)}"
        }
    }

    fun lastMeetingLanguageFor(meetingId: String): Flow<String?> = dataStore.data.map { preferences ->
        val stored = preferences[KEY_LAST_JOINED_LANGUAGE] ?: return@map null
        val id = stored.substringBefore('|')
        if (id == meetingId) stored.substringAfter('|', "").takeIf { it.isNotEmpty() } else null
    }

    // Auto-join meetings
    val autoJoinMeetings: Flow<Boolean> = dataStore.data.map { preferences ->
        preferences[KEY_AUTO_JOIN_MEETINGS] ?: false
    }

    suspend fun setAutoJoinMeetings(enabled: Boolean) {
        dataStore.edit { preferences ->
            preferences[KEY_AUTO_JOIN_MEETINGS] = enabled
        }
    }

    // Notifications
    val notificationsEnabled: Flow<Boolean> = dataStore.data.map { preferences ->
        preferences[KEY_NOTIFICATION_ENABLED] ?: true
    }

    suspend fun setNotificationsEnabled(enabled: Boolean) {
        dataStore.edit { preferences ->
            preferences[KEY_NOTIFICATION_ENABLED] = enabled
        }
    }

    // Dark mode
    val darkMode: Flow<String> = dataStore.data.map { preferences ->
        preferences[KEY_DARK_MODE] ?: "system"
    }

    suspend fun setDarkMode(mode: String) {
        dataStore.edit { preferences ->
            preferences[KEY_DARK_MODE] = mode
        }
    }

    // Clear all preferences
    suspend fun clearAll() {
        dataStore.edit { preferences ->
            preferences.clear()
        }
    }
}
