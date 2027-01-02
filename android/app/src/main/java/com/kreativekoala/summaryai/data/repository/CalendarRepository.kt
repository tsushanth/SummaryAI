package com.kreativekoala.summaryai.data.repository

import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.*
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Repository for calendar integration operations
 */
@Singleton
class CalendarRepository @Inject constructor(
    private val api: SummaryAIApi
) {
    /**
     * Get all calendar connections
     */
    suspend fun getConnections(): Result<List<CalendarConnection>> = withContext(Dispatchers.IO) {
        try {
            val response = api.getCalendarConnections()
            Result.success(response.connections.map { it.toDomain() })
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get OAuth URL for connecting a calendar
     */
    suspend fun getAuthUrl(provider: String): Result<String> = withContext(Dispatchers.IO) {
        try {
            val response = api.connectCalendar(provider)
            Result.success(response.url)
        } catch (e: Exception) {
            // The HttpException carries the server's stable code (422 PROVIDER_NOT_CONFIGURED = no OAuth app for this provider, e.g.
            // Outlook); the screen turns it into text in the user's language (ApiErrors).
            Result.failure(e)
        }
    }

    /**
     * Disconnect a calendar
     */
    suspend fun disconnect(provider: String): Result<Unit> = withContext(Dispatchers.IO) {
        try {
            api.disconnectCalendar(provider)
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /** Turns automatic recording of a calendar's meetings on or off; returns the connection as the server now has it. */
    suspend fun setAutoJoin(provider: String, autoJoin: Boolean): Result<CalendarConnection> = withContext(Dispatchers.IO) {
        try {
            Result.success(api.setCalendarAutoJoin(provider, CalendarAutoJoinRequest(autoJoin)).connection.toDomain())
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Trigger calendar sync
     */
    suspend fun syncCalendar(): Result<Unit> = withContext(Dispatchers.IO) {
        try {
            api.syncCalendar()
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}

// Extension functions
private fun CalendarConnectionDto.toDomain() = CalendarConnection(
    id = id,
    provider = provider,
    providerEmail = providerEmail,
    syncEnabled = syncEnabled,
    lastSyncedAt = lastSyncedAt,
    autoJoin = autoJoin == true,
    nextRecordedStart = nextRecordedMeeting?.scheduledStart,
    upcomingMeetings = upcomingMeetings ?: 0
)
