package com.kreativekoala.summaryai.ui.calendar

import android.text.format.DateFormat
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Calendar screen funnel (activation_events, name `calendar_step`). Short codes only. */
object CalendarFunnel {
    const val EVENT = "calendar_step"
}

/**
 * The next recorded meeting's start in the phone's time zone, e.g. "Wed, Dec 24, 10:00 AM". Null when the server's
 * value cannot be read.
 */
fun formatMeetingStart(iso: String, locale: Locale = Locale.getDefault(), zone: ZoneId = ZoneId.systemDefault()): String? {
    val instant = runCatching { OffsetDateTime.parse(iso).toInstant() }.getOrNull()
        ?: runCatching { Instant.parse(iso) }.getOrNull()
        ?: return null
    val pattern = runCatching { DateFormat.getBestDateTimePattern(locale, "EEEMMMdjmm") }.getOrNull() ?: "EEE, MMM d, HH:mm"
    return DateTimeFormatter.ofPattern(pattern, locale).format(instant.atZone(zone))
}
