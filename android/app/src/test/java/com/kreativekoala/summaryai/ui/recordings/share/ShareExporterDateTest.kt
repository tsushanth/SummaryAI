package com.kreativekoala.summaryai.ui.recordings.share

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import java.util.Locale
import java.util.TimeZone

class ShareExporterDateTest {
    private lateinit var savedZone: TimeZone

    @Before
    fun pacificTime() {
        savedZone = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("America/Los_Angeles"))
    }

    @After
    fun restore() = TimeZone.setDefault(savedZone)

    @Test
    fun `server timestamp is shown in the device zone`() {
        assertEquals("Nov 27, 2026, 4:15 PM", ShareExporter.exportDateText("2026-11-28T00:15:00.123456+00:00", Locale.US))
    }

    @Test
    fun `timestamp without offset is read as UTC`() {
        assertEquals("Nov 27, 2026, 4:15 PM", ShareExporter.exportDateText("2026-11-28T00:15:00", Locale.US))
    }

    @Test
    fun `unparseable value falls back to the raw string`() {
        assertEquals("yesterday-ish", ShareExporter.exportDateText(" yesterday-ish ", Locale.US))
        assertEquals("2026-11-27", ShareExporter.exportDateText("2026-11-27", Locale.US))
        assertEquals("", ShareExporter.exportDateText("", Locale.US))
    }
}
