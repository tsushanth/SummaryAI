package com.kreativekoala.summaryai.ui.livecaption

import android.speech.SpeechRecognizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveCaptionSessionTest {
    @Test fun aFailedSessionSendsTheBucketAndNoText() {
        val s = LiveCaptionSession()
        s.onText("")
        s.onError(LiveCaptionSession.bucketOf(SpeechRecognizer.ERROR_NETWORK))
        assertEquals(mapOf("got_text" to false, "error" to "network"), s.finish())
    }

    @Test fun aSessionWithCaptionsIsOk() {
        val s = LiveCaptionSession()
        s.onText("hello there")
        s.onError(null)
        assertEquals(mapOf("got_text" to true, "error" to "none"), s.finish())
    }

    @Test fun oneRowPerSession() {
        val s = LiveCaptionSession()
        s.finish()
        assertNull(s.finish())
    }

    @Test fun theFirstErrorWins() {
        val s = LiveCaptionSession()
        s.onError(LiveCaptionSession.UNAVAILABLE)
        s.onError("audio")
        assertEquals("unavailable", s.finish()!!["error"])
    }

    @Test fun everyRecognizerCodeMapsToAFixedBucket() {
        for (code in -5..20) assertTrue(LiveCaptionSession.bucketOf(code) in LiveCaptionSession.ERROR_BUCKETS)
        assertEquals("language", LiveCaptionSession.bucketOf(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE))
        assertEquals("permission", LiveCaptionSession.bucketOf(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS))
    }

    /** Server rule: enum strings ^[a-z0-9._:-]{1,40}$ (backend/src/services/activationEvents.ts). */
    @Test fun bucketsPassTheServerSanitizer() {
        for (b in LiveCaptionSession.ERROR_BUCKETS) assertTrue(b, b.matches(Regex("^[a-z0-9._:-]{1,40}$")))
    }
}
