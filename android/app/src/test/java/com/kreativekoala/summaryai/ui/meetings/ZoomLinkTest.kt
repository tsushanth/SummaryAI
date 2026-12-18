package com.kreativekoala.summaryai.ui.meetings

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Join meeting hint for a Zoom link without its passcode. Same cases as web/scripts/meetingLink.test.mjs. */
class ZoomLinkTest {
    @Test fun `a Zoom meeting link without pwd warns`() {
        for (url in listOf(
            "https://zoom.us/j/12345678901",
            "https://us02web.zoom.us/j/1?pwd=",
            "zoom.us/j/12345678901",
            "https://zoom.com/my/someroom",
            "https://x.zoomgov.com/j/1",
        )) assertTrue(url, ZoomLink.missingPasscode(url))
    }

    @Test fun `a Zoom link with its passcode does not warn`() {
        assertFalse(ZoomLink.missingPasscode("https://us05web.zoom.us/j/12345678901?pwd=AbC.1"))
        assertFalse(ZoomLink.missingPasscode("https://zoom.us/j/1?uname=x&PWD=abc"))
    }

    @Test fun `a vanity subdomain is checked like zoom_us`() {
        assertTrue(ZoomLink.missingPasscode("https://company.zoom.us/j/98765432100"))
        assertFalse(ZoomLink.missingPasscode("https://company.zoom.us/j/98765432100?pwd=xyz"))
    }

    @Test fun `other platforms, other Zoom pages, look-alikes and junk never warn`() {
        for (url in listOf(
            "https://meet.google.com/abc-defg-hij",
            "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x",
            "https://zoom.us/w/12345678901",
            "https://us02web.zoom.us/webinar/register/WN_abc",
            "https://notzoom.us/j/1",
            "https://zoom.us.example.com/j/1",
            "zoom",
            "",
        )) assertFalse(url, ZoomLink.missingPasscode(url))
    }
}
