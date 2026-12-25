package com.kreativekoala.summaryai.data.repository

import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.CompleteUploadResponse
import com.kreativekoala.summaryai.data.api.models.CreateRecordingRequest
import com.kreativekoala.summaryai.data.api.models.CreateRecordingResponse
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import com.kreativekoala.summaryai.util.OutputLanguageSource
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.lang.reflect.Proxy

/** Every attempt names the recording, and audio that is already on the server is not sent a second time. */
class UploadAlreadyOnServerTest {
    @get:Rule val folder = TemporaryFolder()
    private val server = MockWebServer()
    private val sentIds = mutableListOf<String?>()

    @Before fun setUp() = server.start()
    @After fun tearDown() = server.shutdown()

    /** Uploads once with the server answering create with [extra]; returns how many PUTs storage saw. */
    private fun putsWhenCreateAnswers(extra: String): Int = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200))
        val gson = Gson()
        val recording = """{"id":"r1","user_id":"u","status":"uploading"}"""
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, method, args ->
            when (method.name) {
                "createRecording" -> {
                    sentIds += (args[0] as CreateRecordingRequest).clientRecordingId
                    gson.fromJson(
                        """{"recording":$recording,"upload":{"url":"${server.url("/put")}","method":"PUT","headers":{}}$extra}""",
                        CreateRecordingResponse::class.java,
                    )
                }
                "completeUpload" -> gson.fromJson("""{"recording":$recording,"job":{"id":"j","status":"queued"}}""", CompleteUploadResponse::class.java)
                else -> throw AssertionError("unexpected ${method.name}")
            }
        } as SummaryAIApi
        val repo = RecordingsRepository(api, OkHttpClient(), SampleMeetingStore(FakeSharedPreferences()), OutputLanguageSource { null }, OkHttpClient())
        val audio = folder.newFile().apply { writeText("audio") }
        assertTrue(repo.uploadRecording("t", audio, 31, clientRecordingId = "id-1").isSuccess)
        server.requestCount
    }

    @Test fun `already uploaded is completed without a PUT`() {
        assertEquals(0, putsWhenCreateAnswers(""","already_uploaded":true"""))
        assertEquals(listOf<String?>("id-1"), sentIds)
    }

    @Test fun `an older server that says nothing gets the audio`() {
        assertEquals(1, putsWhenCreateAnswers(""))
    }
}
