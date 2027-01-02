package com.kreativekoala.summaryai.service

import android.media.MediaMuxer
import com.kreativekoala.summaryai.service.FileImportRules.Refusal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FileImportRulesTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun `limits are the backend's create-recording limits`() {
        // backend/src/config: MAX_RECORDING_DURATION_SECONDS=14400, MAX_AUDIO_FILE_SIZE_MB=2048
        assertEquals(14_400, FileImportRules.MAX_SECONDS)
        assertEquals(2048L * 1024 * 1024, FileImportRules.MAX_BYTES)
        assertEquals(4, FileImportRules.MAX_HOURS)
    }

    @Test fun `files up to 4 hours and 2 GB are sent, longer or larger are refused`() {
        assertNull(FileImportRules.check(14_400, FileImportRules.MAX_BYTES))
        assertEquals(Refusal.TOO_BIG, FileImportRules.check(14_401, 1))
        assertEquals(Refusal.TOO_BIG, FileImportRules.check(60, FileImportRules.MAX_BYTES + 1))
    }

    @Test fun `unknown length or size is not refused`() {
        assertNull(FileImportRules.check(null, null))
        assertNull(FileImportRules.check(null, 10))
        assertNull(FileImportRules.check(10, null))
    }

    @Test fun `length is rounded up to whole seconds and zero means unknown`() {
        assertEquals(2, FileImportRules.seconds(1_001))
        assertEquals(1, FileImportRules.seconds(1_000))
        assertNull(FileImportRules.seconds(0))
        assertNull(FileImportRules.seconds(null))
        // 4 h and one millisecond is over the limit
        assertEquals(Refusal.TOO_BIG, FileImportRules.check(FileImportRules.seconds(14_400_001), null))
    }

    @Test fun `audio tracks map to a muxer that holds them without re-encoding`() {
        assertEquals(MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4, FileImportRules.muxerFormatFor("audio/mp4a-latm"))
        assertEquals(MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM, FileImportRules.muxerFormatFor("audio/opus"))
        assertEquals(MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM, FileImportRules.muxerFormatFor("audio/vorbis"))
        assertEquals(MediaMuxer.OutputFormat.MUXER_OUTPUT_3GPP, FileImportRules.muxerFormatFor("audio/3gpp"))
        // mp3, AC-3 and others: the original video is sent
        assertNull(FileImportRules.muxerFormatFor("audio/mpeg"))
        assertNull(FileImportRules.muxerFormatFor("audio/ac3"))
        assertEquals("audio/mp4", FileImportRules.contentTypeForMuxer(MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4))
        assertEquals("audio/webm", FileImportRules.contentTypeForMuxer(MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM))
    }

    @Test fun `content type keeps audio and video types and falls back to the app's own`() {
        assertEquals("audio/mpeg", FileImportRules.contentTypeFor("audio/mpeg"))
        assertEquals("video/mp4", FileImportRules.contentTypeFor("Video/MP4"))
        assertEquals("audio/mp4", FileImportRules.contentTypeFor(null))
        assertEquals("audio/mp4", FileImportRules.contentTypeFor("application/octet-stream"))
        assertEquals("audio/mp4", FileImportRules.contentTypeFor("audio/mpeg\nx: y"))
        assertTrue(FileImportRules.isVideo("video/quicktime"))
        assertFalse(FileImportRules.isVideo("audio/mp4"))
        assertFalse(FileImportRules.isVideo(null))
    }

    @Test fun `title is the file name without its extension`() {
        assertEquals("Team sync 12-28", FileImportRules.titleFrom("Team_sync_12-28.m4a"))
        assertEquals("interview.final", FileImportRules.titleFrom("interview.final.mp4"))
        assertEquals("notes", FileImportRules.titleFrom("notes"))
        assertEquals(".hidden", FileImportRules.titleFrom(".hidden"))
        assertNull(FileImportRules.titleFrom("   "))
        assertNull(FileImportRules.titleFrom(null))
        assertEquals(255, FileImportRules.titleFrom("a".repeat(400) + ".mp3")!!.length)
    }

    @Test fun `the file is opened before its details, and lost access to the details still sends it`() {
        var granted = true
        val calls = mutableListOf<String>()
        val source = FileImportRules.openSource(
            open = { calls += "open"; if (!granted) throw SecurityException("revoked"); "audio".byteInputStream() },
            // The share's screen closed meanwhile: the grant has ended when the name and size are asked for.
            details = { calls += "details"; granted = false; throw SecurityException("revoked") },
        )
        assertEquals(listOf("open", "details"), calls)
        assertTrue(source is FileImportRules.Source.Open)
        source as FileImportRules.Source.Open
        assertEquals("audio", source.input.readBytes().decodeToString())
        assertEquals(FileImportRules.Details(), source.details)
    }

    @Test fun `no access to the file is a refusal, not a crash`() {
        assertEquals(
            FileImportRules.Source.NoAccess,
            FileImportRules.openSource(open = { throw SecurityException("no grant") }, details = { FileImportRules.Details("a.m4a", 1) }),
        )
        assertEquals(
            FileImportRules.Source.Unopenable,
            FileImportRules.openSource(open = { null }, details = { FileImportRules.Details() }),
        )
        assertEquals(
            FileImportRules.Source.Unopenable,
            FileImportRules.openSource(open = { throw java.io.FileNotFoundException("gone") }, details = { FileImportRules.Details() }),
        )
        val ok = FileImportRules.openSource(open = { "x".byteInputStream() }, details = { FileImportRules.Details("a.m4a", 1) })
        assertEquals(FileImportRules.Details("a.m4a", 1), (ok as FileImportRules.Source.Open).details)
    }

    @Test fun `reading the length or the audio track first leaves the whole file for the copy`() {
        folder.newFile("shared.mp4").apply { writeText("0123456789") }.inputStream().use { input ->
            input.skip(2) // a file inside a bigger one does not start at 0
            val read = FileImportRules.readAndRewind(input.fd, shared = { input.readBytes().size }, separate = { -1 })
            assertEquals(8, read)
            // A failed extraction is rewound too: the whole video is sent instead.
            runCatching {
                FileImportRules.readAndRewind<Unit>(input.fd, shared = { input.read(); error("bad track") }, separate = {})
            }
            assertEquals("23456789", input.readBytes().decodeToString())
        }
    }

    @Test fun `a file that cannot be rewound is left for the copy and opened separately`() {
        // A descriptor without a position, like a pipe.
        val read = FileImportRules.readAndRewind(java.io.FileDescriptor(), shared = { "shared" }, separate = { "separate" })
        assertEquals("separate", read)
    }

    @Test fun `length buckets never carry the exact length`() {
        assertEquals("unknown", FileImportRules.lengthBucket(null))
        assertEquals("under_30s", FileImportRules.lengthBucket(29))
        assertEquals("under_10m", FileImportRules.lengthBucket(30))
        assertEquals("under_1h", FileImportRules.lengthBucket(600))
        assertEquals("under_4h", FileImportRules.lengthBucket(14_400))
        assertEquals("over_4h", FileImportRules.lengthBucket(14_401))
    }

    @Test fun `sidecar keeps the content type and the imported mark`() {
        val file = folder.newFile("import_1.m4a")
        val meta = PendingUploadMeta(title = "Call", durationSeconds = 90, owner = "u1", contentType = "audio/mpeg", imported = true)
        meta.writeFor(file)
        assertEquals(meta, PendingUploadMeta.read(file))
    }

    @Test fun `a recording's sidecar from before stays the app's own audio`() {
        val file = folder.newFile("recording_1.m4a")
        File(file.parentFile, "recording_1.meta").writeText("title=Old\nduration=7\n")
        val meta = PendingUploadMeta.read(file)
        assertNull(meta.contentType)
        assertFalse(meta.imported)
    }

    @Test fun `an imported file of a guest is kept on the phone and not sent before sign-up`() {
        val file = folder.newFile("import_2.m4a").apply { writeText("x") }
        PendingUploadMeta(title = "Lecture", durationSeconds = 120, guest = true, imported = true, contentType = "audio/mp4").writeFor(file)
        assertFalse(PendingUploadMeta.read(file).mayBeSentBy(null))
        assertEquals(listOf(file), GuestRecordings.guestAmong(listOf(file), recording = null))
    }
}
