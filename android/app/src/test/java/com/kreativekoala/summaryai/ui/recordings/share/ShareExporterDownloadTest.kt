package com.kreativekoala.summaryai.ui.recordings.share

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class ShareExporterDownloadTest {

    @get:Rule val tmp = TemporaryFolder()

    private lateinit var server: MockWebServer
    private val client = OkHttpClient()

    @Before fun setUp() {
        server = MockWebServer().also { it.start() }
    }

    @After fun tearDown() {
        server.shutdown()
    }

    private fun download(out: File): File = ShareExporter.downloadTo(
        client = client,
        url = server.url("/a.m4a").toString(),
        outFileFor = { out },
        httpError = { IllegalStateException("http $it") },
        emptyError = { IllegalStateException("empty") },
    )

    @Test fun `success writes the full body and releases the connection`() {
        server.enqueue(MockResponse().setBody("audio-bytes"))
        val out = File(tmp.root, "a.m4a")

        val result = download(out)

        assertEquals("audio-bytes", result.readText())
        assertEquals(1, client.connectionPool.idleConnectionCount())
    }

    @Test fun `non-2xx throws, writes nothing and releases the connection`() {
        server.enqueue(MockResponse().setResponseCode(403).setBody("expired"))
        val out = File(tmp.root, "a.m4a")

        try {
            download(out)
            fail("expected failure")
        } catch (e: IllegalStateException) {
            assertEquals("http 403", e.message)
        }
        assertFalse(out.exists())
        assertEquals(1, client.connectionPool.idleConnectionCount())
    }

    @Test fun `a download that drops partway leaves no partial file`() {
        val body = Buffer().write(ByteArray(512 * 1024) { 7 })
        server.enqueue(MockResponse().setBody(body).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
        val out = File(tmp.root, "a.m4a")

        try {
            download(out)
            fail("expected failure")
        } catch (expected: IOException) {
            // the connection dropped mid-body
        }
        assertFalse(out.exists())
    }

    @Test fun `audio shares reuse one client with timeouts`() {
        assertSame(ShareExporter.audioClient, ShareExporter.audioClient)
        assertTrue(ShareExporter.audioClient.callTimeoutMillis > 0)
        assertTrue(ShareExporter.audioClient.readTimeoutMillis > 0)
    }
}
