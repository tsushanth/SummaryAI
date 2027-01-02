package com.kreativekoala.summaryai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class GuestRecordingsTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun audio(name: String, meta: PendingUploadMeta?, modified: Long): File =
        tmp.newFile(name).apply { writeBytes(ByteArray(10)); meta?.writeFor(this); setLastModified(modified) }

    @Test fun guestRecordingsAreListedNewestFirstAndNeverTheOneBeingRecorded() {
        val old = audio("a.m4a", PendingUploadMeta(guest = true), 1_000)
        val new = audio("b.m4a", PendingUploadMeta(guest = true), 2_000)
        val live = audio("c.m4a", PendingUploadMeta(guest = true), 3_000)
        audio("d.m4a", PendingUploadMeta(owner = "u1"), 4_000)
        assertEquals(listOf(new, old), GuestRecordings.guestAmong(tmp.root.listFiles()!!.filter { it.name.endsWith(".m4a") }, live))
    }

    @Test fun aGuestRecordingIsNeverOfferedForUploadUntilClaimed() {
        val f = audio("a.m4a", PendingUploadMeta(title = "t", durationSeconds = 40, guest = true), 1_000)
        assertFalse(PendingUploadMeta.read(f).mayBeSentBy("u1"))
        assertFalse(PendingUploadMeta.read(f).mayBeSentBy(null))
        GuestRecordings.claimAll(listOf(f), "u1")
        val m = PendingUploadMeta.read(f)
        assertTrue(m.mayBeSentBy("u1"))
        assertFalse(m.mayBeSentBy("u2"))
        assertEquals("u1", m.owner); assertEquals("t", m.title); assertEquals(40, m.durationSeconds); assertFalse(m.guest)
    }

    @Test
    fun aClaimedRecordingIsDueForTheAutomaticUploadAtOnce() {
        // The app may die between sign-up and the upload; the automatic retry must then send it, and only for its owner.
        val f = audio("b.m4a", PendingUploadMeta(title = "t", durationSeconds = 40, guest = true), 1_000)
        GuestRecordings.claimAll(listOf(f), "u1")
        assertEquals(null, AutomaticUploadRetry.claim(listOf(f), "u2", nowMs = System.currentTimeMillis()))
        val claim = AutomaticUploadRetry.claim(listOf(f), "u1", nowMs = System.currentTimeMillis())
        assertEquals(f, claim?.file)
    }

    @Test
    fun aGuestRecordingIsNeverSentAutomatically() {
        val f = audio("c.m4a", PendingUploadMeta(title = "t", durationSeconds = 40, guest = true, retryAutomatically = true), 1_000)
        assertEquals(null, AutomaticUploadRetry.claim(listOf(f), "u1", nowMs = 10 * 60_000L + 5_000))
    }

    @Test
    fun aRecordingTooShortForASummaryStaysOnThePhoneAfterSignUp() {
        val short = audio("s.m4a", PendingUploadMeta(title = "t", durationSeconds = 21, guest = true), 1_000)
        val ok = audio("o.m4a", PendingUploadMeta(title = "t", durationSeconds = 30, guest = true), 2_000)
        val unknown = audio("u.m4a", PendingUploadMeta(title = "t", durationSeconds = 0, guest = true), 3_000)
        assertEquals(listOf(ok, unknown), GuestRecordings.claimAll(listOf(short, ok, unknown), "u1"))
        val m = PendingUploadMeta.read(short)
        assertTrue(m.guest); assertEquals(null, m.owner); assertFalse(m.mayBeSentBy("u1"))
        assertEquals(null, AutomaticUploadRetry.claim(listOf(short), "u1", nowMs = System.currentTimeMillis()))
    }
}
