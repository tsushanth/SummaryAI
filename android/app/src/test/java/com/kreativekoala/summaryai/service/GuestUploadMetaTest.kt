package com.kreativekoala.summaryai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Guest first summary (2026-12-27): the phone remembers its guest upload so sign-up claims it instead of uploading again. */
class GuestUploadMetaTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun guestUploadFieldsSurviveTheSidecarAndTheClaimAfterSignUp() {
        val f = tmp.newFile("a.m4a").apply { writeBytes(ByteArray(10)) }
        PendingUploadMeta(title = "t", durationSeconds = 45, guest = true, guestRecordingId = "rec-1", guestToken = "tok_-1", guestExpiresMs = 5_000).writeFor(f)
        GuestRecordings.claimAll(listOf(f), "u1")
        val m = PendingUploadMeta.read(f)
        assertEquals("rec-1", m.guestRecordingId)
        assertEquals("tok_-1", m.guestToken)
        assertEquals(5_000L, m.guestExpiresMs)
        assertEquals("u1", m.owner)
        assertTrue(m.claimableGuestUpload(nowMs = 4_999))
        assertFalse("after 24 h the server has deleted it: upload the phone's copy", m.claimableGuestUpload(nowMs = 5_000))
    }

    @Test fun aRecordingWithoutGuestUploadIsNotClaimable() {
        assertFalse(PendingUploadMeta(guest = true).claimableGuestUpload(0))
        assertFalse(PendingUploadMeta(guestRecordingId = "r", guestExpiresMs = Long.MAX_VALUE).claimableGuestUpload(0))
    }

    @Test fun deviceIdIsAOneWayHashNeverTheAndroidId() {
        val h = GuestDevice.hash("9774d56d682e549c")
        assertTrue(Regex("^[a-f0-9]{64}$").matches(h))
        assertFalse(h.contains("9774d56d682e549c"))
        assertEquals(h, GuestDevice.hash("9774d56d682e549c"))
        assertNotEquals(h, GuestDevice.hash("9774d56d682e549d"))
    }
}
