package com.kreativekoala.summaryai.data.repository

import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.AttendeeRecapRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import javax.inject.Inject
import javax.inject.Singleton

/** What GET /api/attendee-recap says: whether the switch may be shown, and whether it is on. */
data class AttendeeRecapSetting(val available: Boolean, val enabled: Boolean)

/** The attendee recap on/off preference (backend routes/attendeeRecap.ts). Never throws: failures come back as Results. */
@Singleton
class AttendeeRecapRepository @Inject constructor(
    private val api: SummaryAIApi
) {
    private suspend fun <T> io(block: suspend () -> T): Result<T> = withContext(Dispatchers.IO) {
        try {
            Result.success(block())
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun load(): Result<AttendeeRecapSetting> = io {
        val r = api.getAttendeeRecap()
        AttendeeRecapSetting(available = r.available == true, enabled = r.available == true && r.enabled == true)
    }

    /** Saves the choice; on success returns the value the server stored. */
    suspend fun save(enabled: Boolean): Result<Boolean> =
        io { api.setAttendeeRecap(AttendeeRecapRequest(enabled)).enabled ?: enabled }
}
