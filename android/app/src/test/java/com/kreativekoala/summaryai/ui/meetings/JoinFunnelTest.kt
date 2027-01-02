package com.kreativekoala.summaryai.ui.meetings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JoinFunnelTest {
    @Test fun knownPlatformsAreNamed() {
        assertEquals("zoom", JoinFunnel.platform("https://us02web.zoom.us/j/123?pwd=abc"))
        assertEquals("zoom", JoinFunnel.platform("zoom.us/j/123"))
        assertEquals("google_meet", JoinFunnel.platform("https://meet.google.com/abc-defg-hij"))
        assertEquals("teams", JoinFunnel.platform("https://teams.microsoft.com/l/meetup-join/x"))
        assertEquals("teams", JoinFunnel.platform("https://teams.live.com/meet/123"))
        assertEquals("webex", JoinFunnel.platform("https://acme.webex.com/meet/bob"))
    }

    @Test fun anythingElseIsOther() {
        assertEquals("other", JoinFunnel.platform("https://example.com/meeting"))
        assertEquals("other", JoinFunnel.platform("notazoom.us.evil.com/j/1"))
        assertEquals("other", JoinFunnel.platform(""))
    }

    @Test fun invalidReasons() {
        assertNull(JoinFunnel.invalidReason("https://meet.google.com/abc-defg-hij"))
        assertEquals("not_url", JoinFunnel.invalidReason("hello there"))
        assertEquals("not_url", JoinFunnel.invalidReason("   "))
        assertEquals("not_url", JoinFunnel.invalidReason("abc"))
        assertEquals("unknown_platform", JoinFunnel.invalidReason("https://example.com/x"))
    }
}
