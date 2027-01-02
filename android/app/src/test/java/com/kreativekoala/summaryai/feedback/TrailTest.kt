package com.kreativekoala.summaryai.feedback

import com.kreativekoala.enjoy.SessionTrail
import com.kreativekoala.summaryai.service.review.EnjoyPrompt
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class TrailTest {
    private val codeRe = Regex("^[A-Za-z0-9_.:-]{1,40}$")
    private val actionRe = Regex("^[a-z0-9_]{1,40}$")

    @Before fun reset() = Trail.resetForTest()

    private fun http(status: Int, body: String = "") =
        HttpException(Response.error<Unit>(status, body.toResponseBody("application/json".toMediaType())))

    @Test fun codesAreShortIdsNeverMessages() {
        assertEquals("http_503", Trail.code(http(503)))
        assertEquals("http_402:BOT_CAP_REACHED", Trail.code(http(402, """{"error":{"code":"BOT_CAP_REACHED","message":"You used all"}}""")))
        assertEquals("timeout", Trail.code(SocketTimeoutException("secret title")))
        assertEquals("no_host", Trail.code(UnknownHostException("api.example")))
        assertEquals("io", Trail.code(IOException("my meeting about x")))
        assertEquals("IllegalArgumentException", Trail.code(IllegalArgumentException("Weekly sync with Bob")))
        assertEquals("storage_put_http_503:Exception", Trail.code("storage_put_http_503", Exception("Upload failed: 503")))
        assertEquals("error", Trail.code(null))
        // A server code that is not a plain id is dropped, never forwarded.
        assertEquals("http_400", Trail.code(http(400, """{"error":{"code":"has spaces in it","message":"x"}}""")))
        for (c in listOf(Trail.code("a".repeat(30), http(503)), Trail.sanitize("x y/z"), Trail.sanitize(""))) {
            assertTrue(c, codeRe.matches(c))
        }
    }

    @Test fun actionIdsAreValid() {
        for (a in listOf(Trail.RECORD, Trail.UPLOAD, Trail.UPLOAD_AUTO, Trail.SUMMARY, Trail.BOT_JOIN, Trail.EXPORT)) {
            assertTrue(a, actionRe.matches(a))
        }
    }

    @Test fun summaryWaitIsUploadEndToSummaryShownOnce() {
        Trail.uploadFinished("rec1", audioSeconds = 60, nowMs = 1_000L)
        assertEquals(41_000L, Trail.summaryWaitMs("rec1", nowMs = 42_000L))
        assertEquals("unknown after it was used", 0L, Trail.summaryWaitMs("rec1", nowMs = 50_000L))
        assertEquals("not seen by this process", 0L, Trail.summaryWaitMs("other", nowMs = 50_000L))
    }

    @Test fun endRecordsOutcomeAndCode() {
        Trail.end(Trail.EXPORT, 120L, null)
        assertEquals("export", SessionTrail.snapshot()["last_action"])
        assertEquals(SessionTrail.OK, SessionTrail.snapshot()["last_outcome"])
        Trail.end(Trail.UPLOAD, 5_000L, http(503), "storage_put:http_503")
        var s = SessionTrail.snapshot()
        assertEquals("upload", s["last_action"]); assertEquals("failed", s["last_outcome"]); assertEquals("storage_put:http_503", s["last_error_code"])
        Trail.end(Trail.BOT_JOIN, 10L, kotlinx.coroutines.CancellationException("left"))
        s = SessionTrail.snapshot()
        assertEquals("bot_join", s["last_action"]); assertEquals("cancelled", s["last_outcome"]); assertFalse(s.containsKey("last_error_code"))
        Trail.summaryFailed("recX"); Trail.summaryFailed("recX")
        s = SessionTrail.snapshot()
        assertEquals("summary", s["last_action"]); assertEquals("processing_failed", s["last_error_code"])
        assertTrue("a second open of the same failed recording is not a new failure", s["recent_actions"]!!.startsWith("summary:failed>bot_join"))
    }

    /** GA4 forwarding keeps the trail's string params as strings (only has_text is converted). */
    @Test fun trailParamsPassThroughToAnalytics() {
        val ctx = mapOf("placement" to "summary_screen", "last_action" to "upload", "last_outcome" to "failed",
            "last_error_code" to "http_503", "install_hash" to "0123456789abcdef0123456789abcdef", "last_duration_s" to "4.2")
        assertEquals(ctx, EnjoyPrompt.analyticsParams(ctx))
    }

    private val src = File("src/main/java/com/kreativekoala/summaryai")

    @Test fun wiredInApplicationAfterEnjoyInit() {
        val app = File(src, "MeetingMindApplication.kt").readText()
        val init = app.indexOf("Enjoy.init(")
        assertTrue(init in 0 until app.indexOf("SessionTrail.init(this)"))
        assertTrue(app.contains("Enjoy.setContextProvider { com.kreativekoala.summaryai.feedback.Trail.context() }"))
        val service = File(src, "service/AudioRecordingService.kt").readText()
        assertTrue(service.contains("audioSeconds = durationSeconds,"))
        assertTrue(service.contains("Trail.uploadFinished(it.id, durationSeconds)"))
    }

    /** A No after a long wait can only be judged slow or normal next to the recording's length. */
    @Test fun uploadAndSummaryWaitsCarryTheRecordingLength() {
        val key = Trail.AUDIO_SECONDS_KEY
        Trail.end(Trail.UPLOAD, 90_000L, null, audioSeconds = 3_600)
        assertEquals("upload", Trail.context()["last_action"]); assertEquals("3600", Trail.context()[key])

        Trail.uploadFinished("long", audioSeconds = 3_600, nowMs = 1_000L)
        Trail.uploadFinished("short", audioSeconds = 30, nowMs = 1_000L)
        Trail.summaryShown("long", nowMs = 241_000L)
        assertEquals("summary", Trail.context()["last_action"]); assertEquals("3600", Trail.context()[key])
        Trail.summaryFailed("short", nowMs = 241_000L)
        assertEquals("failed", Trail.context()["last_outcome"]); assertEquals("30", Trail.context()[key])

        // No wait seen by this process, or no known length: no length either.
        Trail.summaryShown("opened_later", nowMs = 300_000L)
        assertFalse(Trail.context().containsKey(key))
        Trail.end(Trail.UPLOAD, 5_000L, null, audioSeconds = 0)
        assertFalse(Trail.context().containsKey(key))

        // A later action, through Trail or straight on SessionTrail, does not inherit the length.
        Trail.end(Trail.UPLOAD, 5_000L, null, audioSeconds = 30)
        SessionTrail.record(Trail.RECORD, SessionTrail.OK, 0L)
        assertFalse(Trail.context().containsKey(key))
        Trail.end(Trail.EXPORT, 120L, null)
        assertFalse(Trail.context().containsKey(key))
    }

    @Test fun summaryIsRecordedBeforeTheQuestionIsOffered() {
        val review = File(src, "service/review/ReviewAsk.kt").readText()
        assertTrue(review.indexOf("Trail.summaryShown(recordingId)") in 0 until review.indexOf("EnjoyPrompt.maybeShow"))
    }

    @Test fun failureReportsCarryInstallHashFirst() {
        val r = File(src, "FailureReporter.kt").readText()
        assertTrue(r.contains("mapOf(\"install_hash\" to install)"))
        assertTrue(r.contains("JSONObject(first + ctx + tags"))
    }
}
