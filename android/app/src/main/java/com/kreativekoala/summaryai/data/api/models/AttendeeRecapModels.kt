package com.kreativekoala.summaryai.data.api.models

/** PUT /api/attendee-recap */
data class AttendeeRecapRequest(val enabled: Boolean)

/**
 * GET / PUT /api/attendee-recap (backend routes/attendeeRecap.ts). [available] is false while the server switch is off
 * for this account; the app then shows no switch at all.
 */
data class AttendeeRecapResponse(
    val available: Boolean? = null,
    val enabled: Boolean? = null
)
