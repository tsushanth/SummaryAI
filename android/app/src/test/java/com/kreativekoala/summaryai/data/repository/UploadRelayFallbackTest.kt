package com.kreativekoala.summaryai.data.repository

import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.CompleteUploadResponse
import com.kreativekoala.summaryai.data.api.models.CreateRecordingResponse
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import com.kreativekoala.summaryai.util.OutputLanguageSource
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.lang.reflect.Proxy

/** When the direct storage PUT breaks at the connection, the same audio goes through the API's upload relay. */
class UploadRelayFallbackTest {
    @get:Rule val folder = TemporaryFolder()
    private val storage = MockWebServer()
    private val api = MockWebServer()

    @Before fun setUp() { storage.start(); api.start() }
    @After fun tearDown() { storage.shutdown(); api.shutdown() }

    private fun upload(): Pair<Result<*>, Int> = runBlocking {
        val signed = storage.url("/storage/v1/object/upload/sign/recordings-audio/u/r1.m4a?token=abc").toString()
        val created = Gson().fromJson(
            """{"recording":{"id":"r1","user_id":"u","status":"uploading"},
               "upload":{"url":"$signed","method":"PUT","headers":{"Content-Type":"audio/mp4","x-upsert":"true"}}}""",
            CreateRecordingResponse::class.java,
        )
        val completed = Gson().fromJson(
            """{"recording":{"id":"r1","user_id":"u","status":"uploaded"},"job":{"id":"j1","status":"queued"}}""",
            CompleteUploadResponse::class.java,
        )
        val service = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, method, _ ->
            when (method.name) {
                "createRecording" -> created
                "completeUpload" -> completed
                else -> throw AssertionError("unexpected ${method.name}")
            }
        } as SummaryAIApi
        val repo = RecordingsRepository(service, OkHttpClient(), SampleMeetingStore(FakeSharedPreferences()), OutputLanguageSource { null }, OkHttpClient())
        repo.apiBaseUrl = api.url("/").toString()
        val audio = folder.newFile("recording_a.m4a").apply { writeText("audio-bytes") }
        var asked = 0
        repo.uploadRecording("t", audio, 31, onRetryableFailure = { asked++ }) to asked
    }

    @Test fun `a broken direct upload is sent once directly, then through the relay`() {
        storage.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        api.enqueue(MockResponse().setResponseCode(200).setBody("""{"Key":"x"}"""))

        val (result, asked) = upload()

        assertTrue(result.isSuccess)
        assertEquals(0, asked)
        assertEquals("one direct try", 1, storage.requestCount)
        val relayed = api.takeRequest()
        assertEquals("PUT", relayed.method)
        assertEquals("/api/uploads/relay", relayed.path)
        assertEquals(storage.url("/storage/v1/object/upload/sign/recordings-audio/u/r1.m4a?token=abc").toString(), relayed.getHeader("X-Storage-Upload-Url"))
        assertEquals("audio-bytes", relayed.body.readUtf8())
    }

    @Test fun `storage answering 5xx is retried directly, not relayed`() {
        repeat(3) { storage.enqueue(MockResponse().setResponseCode(504)) }

        val (result, asked) = upload()

        assertTrue(result.isFailure)
        assertEquals(1, asked)
        assertEquals(3, storage.requestCount)
        assertEquals(0, api.requestCount)
    }

    @Test fun `when the relay also fails the file is kept for a later retry`() {
        storage.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        repeat(3) { api.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START)) }

        val (result, asked) = upload()

        assertTrue(result.isFailure)
        assertEquals(1, asked)
        assertEquals(1, storage.requestCount)
        assertEquals(3, api.requestCount)
    }
}
