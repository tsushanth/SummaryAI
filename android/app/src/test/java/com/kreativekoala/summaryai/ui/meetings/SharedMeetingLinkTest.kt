package com.kreativekoala.summaryai.ui.meetings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SharedMeetingLinkTest {
    @Test fun meetShareText() {
        assertEquals(
            "https://meet.google.com/abc-defg-hij",
            SharedMeetingLink.extract("Join my meeting: https://meet.google.com/abc-defg-hij"),
        )
    }

    @Test fun zoomInviteKeepsPasscodeAndSkipsOtherLinks() {
        val invite = """
            Bob is inviting you to a scheduled Zoom meeting.
            Download the app: https://zoom.us/download
            Join Zoom Meeting
            https://us05web.zoom.us/j/81234567890?pwd=AbCdEf123.
            Meeting ID: 812 3456 7890
        """.trimIndent()
        // zoom.us/download comes first but is not a meeting.
        assertEquals("https://us05web.zoom.us/j/81234567890?pwd=AbCdEf123", SharedMeetingLink.extract(invite))
        // Only a site page: still filled in, the server judges it.
        assertEquals("https://zoom.us/download", SharedMeetingLink.extract("get it at https://zoom.us/download"))
    }

    @Test fun teamsLinkWithEncodedParts() {
        val link = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%22x%22%7d"
        assertEquals(link, SharedMeetingLink.extract("Microsoft Teams meeting\nJoin: <$link>"))
    }

    @Test fun meetingLinkWinsOverAnEarlierWebLink() {
        assertEquals(
            "https://meet.google.com/abc-defg-hij",
            SharedMeetingLink.extract("Agenda https://docs.example.com/x then https://meet.google.com/abc-defg-hij"),
        )
    }

    @Test fun teamsNewStyleAndMeetLookup() {
        assertEquals("https://teams.microsoft.com/meet/123456?p=abc", SharedMeetingLink.extract("Join https://teams.microsoft.com/meet/123456?p=abc"))
        assertEquals("https://meet.google.com/lookup/abcdef", SharedMeetingLink.extract("https://support.google.com/meet x https://meet.google.com/lookup/abcdef"))
    }

    @Test fun bareHostGetsHttps() {
        assertEquals("https://meet.google.com/abc-defg-hij", SharedMeetingLink.extract("meet.google.com/abc-defg-hij"))
    }

    @Test fun otherWebLinkIsFilledInForTheServerToJudge() {
        assertEquals("https://example.com/room/1", SharedMeetingLink.extract("(https://example.com/room/1)"))
    }

    @Test fun noLink() {
        assertNull(SharedMeetingLink.extract("see you at 3"))
        assertNull(SharedMeetingLink.extract(""))
        assertNull(SharedMeetingLink.extract(null))
        // A look-alike host is not a meeting link, and has no scheme, so nothing.
        assertNull(SharedMeetingLink.extract("notazoom.us.evil.com/j/1"))
    }

    @Test fun storeKeepsOneShareUntilShown() {
        val store = SharedMeetingLinkStore()
        assertNull(store.pending.value)
        store.offer("hello")
        assertEquals("", store.pending.value)
        store.offer("https://meet.google.com/abc-defg-hij")
        assertEquals("https://meet.google.com/abc-defg-hij", store.pending.value)
        store.consume("") // an older share being cleared leaves the newer one
        assertEquals("https://meet.google.com/abc-defg-hij", store.pending.value)
        store.consume("https://meet.google.com/abc-defg-hij")
        assertNull(store.pending.value)
    }
}
