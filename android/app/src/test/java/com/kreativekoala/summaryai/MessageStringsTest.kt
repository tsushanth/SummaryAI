package com.kreativekoala.summaryai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The messages that used to be hard-coded English (live caption, voice actions, credits, subscription) are in
 * strings_messages.xml in every language, and the machine translations are marked for native review. Key and
 * placeholder parity with values/ is checked in [LocalizationParityTest]; the baseline guard
 * (guard.i18n.NoHardcodedUiStringsTest) keeps the literals from coming back.
 */
class MessageStringsTest {
    private val res = File("src/main/res")
    private val keys = listOf(
        "voice_mic_permission_needed",
        "voice_heard_nothing",
        "voice_recognition_unavailable",
        "voice_listening_failed",
        "speech_error_unavailable",
        "coach_unlock_credits_failed",
        "coach_subscription_unavailable",
    )

    private fun strings(file: File): Map<String, String> =
        Regex("""<string name="([^"]+)">(.*)</string>""").findAll(file.readText()).associate { it.groupValues[1] to it.groupValues[2] }

    private val localeFiles: List<File>
        get() = (res.listFiles { f -> f.isDirectory && f.name.startsWith("values-") } ?: emptyArray())
            .map { File(it, "strings_messages.xml") }
            .filter { it.exists() }

    @Test fun defaultsAreEnglishAndComplete() {
        val en = strings(File(res, "values/strings_messages.xml"))
        assertEquals(keys.toSet(), en.keys)
        assertTrue(en.getValue("coach_unlock_credits_failed").contains("%1\$s"))
    }

    @Test fun everyShippedLanguageTranslatesEveryMessage() {
        val dirs = (res.listFiles { f -> f.isDirectory && f.name.startsWith("values-") } ?: emptyArray())
            .filter { File(it, "strings_bot_cap.xml").exists() } // the language folders (not density or night qualifiers)
        assertEquals("language folders", 68, dirs.size)
        val en = strings(File(res, "values/strings_messages.xml"))
        for (dir in dirs) {
            val file = File(dir, "strings_messages.xml")
            assertTrue("${dir.name} lacks strings_messages.xml", file.exists())
            val tr = strings(file)
            assertEquals("${dir.name} keys", keys.toSet(), tr.keys)
            for (k in keys) {
                assertTrue("${dir.name}/$k is still the English text", tr.getValue(k) != en.getValue(k))
                assertTrue("${dir.name}/$k is blank", tr.getValue(k).isNotBlank())
            }
            assertTrue("${dir.name}: credits message must keep its argument", tr.getValue("coach_unlock_credits_failed").contains("%1\$s"))
        }
    }

    @Test fun machineTranslationsAreMarkedForNativeReview() {
        for (file in localeFiles) {
            assertTrue("${file.parentFile.name} missing the machine-translation marker", file.readText().contains("machine-translated, needs native review"))
        }
    }

    @Test fun apostrophesAreEscapedSoAaptAccepts() {
        for (file in localeFiles + File(res, "values/strings_messages.xml")) {
            for ((k, v) in strings(file)) {
                assertTrue("${file.parentFile.name}/$k has an unescaped apostrophe", !Regex("""(?<!\\)'""").containsMatchIn(v))
            }
        }
    }

    @Test fun suggestionStringsExistInEveryLanguage() {
        val en = strings(File(res, "values/strings_language_suggestion.xml"))
        assertEquals(setOf("meeting_language_suggest_action", "meeting_language_suggest_note"), en.keys)
        assertTrue(en.getValue("meeting_language_suggest_action").contains("%1\$s"))
        val enHint = strings(File(res, "values/strings_meeting_language.xml")).getValue("meeting_language_hint_delayed")
        assertTrue("honest hint: final transcript uses the chosen language", !enHint.contains("is not affected"))
        val dirs = (res.listFiles { f -> f.isDirectory && f.name.startsWith("values-") } ?: emptyArray())
            .filter { File(it, "strings_bot_cap.xml").exists() }
        assertEquals(68, dirs.size)
        for (dir in dirs) {
            val file = File(dir, "strings_language_suggestion.xml")
            assertTrue("${dir.name} lacks strings_language_suggestion.xml", file.exists())
            val tr = strings(file)
            assertEquals(en.keys, tr.keys)
            for ((k, v) in tr) assertTrue("${dir.name}/$k is still English", v != en.getValue(k))
            assertTrue("${dir.name}: language name placeholder", tr.getValue("meeting_language_suggest_action").contains("%1\$s"))
            assertTrue("${dir.name} lacks the review marker", file.readText().contains("machine-translated, needs native review"))
            val hint = strings(File(dir, "strings_meeting_language.xml")).getValue("meeting_language_hint_delayed")
            assertTrue("${dir.name}: minutes placeholder kept", hint.contains("%1\$s"))
            assertTrue("${dir.name}: hint not updated", hint != enHint)
        }
    }
}
