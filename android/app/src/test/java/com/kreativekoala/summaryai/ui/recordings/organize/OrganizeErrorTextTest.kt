package com.kreativekoala.summaryai.ui.recordings.organize

import com.kreativekoala.summaryai.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.File

/** The organize and public-link sheets used to show e.message ("HTTP 500 ...", "Unable to resolve host ..."). */
class OrganizeErrorTextTest {
    @Test fun rawFailuresMapToTheFriendlyString() {
        val raw = listOf(
            RuntimeException("HTTP 500 Internal Server Error"),
            java.io.IOException("Unable to resolve host \"api.example.com\""),
            IllegalStateException("{\"error\":\"boom\"}"),
            RuntimeException(null as String?),
            null,
        )
        for (e in raw) assertEquals(R.string.something_went_wrong, organizeErrorText(e))
    }

    @Test fun noExceptionTextReachesTheSheets() {
        val dir = File("src/main/java/com/kreativekoala/summaryai/ui/recordings/organize")
        for (f in dir.listFiles()!!.filter { it.extension == "kt" }) {
            val src = f.readText()
            assertFalse("${f.name} puts exception text in the UI", Regex("""error\s*=\s*[\w()?.]*\.(message|localizedMessage)""").containsMatchIn(src))
            assertFalse("${f.name} shows a raw HTTP code", Regex("\"HTTP \\$").containsMatchIn(src))
        }
    }
}
