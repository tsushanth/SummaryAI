package com.kreativekoala.summaryai.data.repository

import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import com.kreativekoala.summaryai.util.OutputLanguageSource
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory

/** A delete the server refused must not be shown as done. */
class DeleteRecordingResultTest {
    private val server = MockWebServer()

    @Before fun setUp() = server.start()
    @After fun tearDown() = server.shutdown()

    private fun deleteAnswered(status: Int): Boolean = runBlocking {
        server.enqueue(MockResponse().setResponseCode(status))
        val api = Retrofit.Builder().baseUrl(server.url("/")).addConverterFactory(GsonConverterFactory.create()).build()
            .create(SummaryAIApi::class.java)
        RecordingsRepository(api, OkHttpClient(), SampleMeetingStore(FakeSharedPreferences()), OutputLanguageSource { null }, OkHttpClient())
            .deleteRecording("r1").isSuccess
    }

    @Test fun `deleted or already gone is a success`() {
        assertEquals(true, deleteAnswered(204))
        assertEquals(true, deleteAnswered(404))
    }

    @Test fun `a refusal is a failure`() {
        assertEquals(false, deleteAnswered(503))
        assertEquals(false, deleteAnswered(500))
    }
}
