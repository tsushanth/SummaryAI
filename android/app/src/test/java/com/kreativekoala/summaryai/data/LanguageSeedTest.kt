package com.kreativekoala.summaryai.data

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.kreativekoala.summaryai.data.LanguageSeed.Decision
import com.kreativekoala.summaryai.data.LanguageSeed.SOURCE_SEED
import com.kreativekoala.summaryai.data.LanguageSeed.SOURCE_USER
import com.kreativekoala.summaryai.data.LanguageSeed.Stored
import com.kreativekoala.summaryai.data.local.PreferencesManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class LanguageSeedTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @After fun tearDown() = scope.cancel()

    /** The backend allow-list (backend/src/lib/transcriptionLanguage.ts), 35 codes. */
    private val backend = listOf(
        "bg", "ca", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "he", "hi", "hr", "hu", "id", "it", "ja", "ko",
        "lt", "lv", "ms", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sv", "th", "tr", "uk", "vi", "zh",
    )

    private fun catalog(
        codes: List<String> = backend,
        serverDefault: String = "auto",
        fromServer: Boolean = true,
    ) = LanguageCatalog(
        languages = codes.map { MeetingLanguages.Option(it, it) },
        defaultLanguage = serverDefault,
        fromServer = fromServer,
    )

    // ---- seedFor: phone locales x supported list ----

    @Test fun backendListHasThirtyFiveCodes() = assertEquals(35, backend.size)

    @Test fun seedsEverySupportedNonEnglishPhoneLanguage() {
        for (code in backend - "en") {
            assertEquals("phone $code", code, LanguageSeed.seedFor(listOf(code), backend))
        }
    }

    @Test fun regionAndScriptTagsReduceToTheBackendCode() {
        assertEquals("ru", LanguageSeed.seedFor(listOf("ru-RU"), backend))
        assertEquals("es", LanguageSeed.seedFor(listOf("es-MX"), backend))
        assertEquals("pt", LanguageSeed.seedFor(listOf("pt-BR"), backend))
        assertEquals("pt", LanguageSeed.seedFor(listOf("pt-PT"), backend))
        assertEquals("hi", LanguageSeed.seedFor(listOf("hi-IN"), backend))
        assertEquals("zh", LanguageSeed.seedFor(listOf("zh-Hant-TW"), backend))
        assertEquals("zh", LanguageSeed.seedFor(listOf("zh-CN"), backend))
        assertEquals("fr", LanguageSeed.seedFor(listOf("fr_CA"), backend))
    }

    @Test fun legacyAndroidCodesMapToTheBackendCode() {
        assertEquals("id", LanguageSeed.seedFor(listOf("in-ID"), backend))
        assertEquals("he", LanguageSeed.seedFor(listOf("iw-IL"), backend))
        assertEquals("no", LanguageSeed.seedFor(listOf("nb-NO"), backend))
        assertEquals("no", LanguageSeed.seedFor(listOf("nn-NO"), backend))
    }

    @Test fun englishKeepsAuto() {
        assertNull(LanguageSeed.seedFor(listOf("en-US"), backend))
        assertNull(LanguageSeed.seedFor(listOf("en-GB"), backend))
        assertNull(LanguageSeed.seedFor(listOf("en"), backend))
    }

    @Test fun languagesTheBackendCannotTranscribeAreNeverSeeded() {
        // ar, bn, ur, fa, tl, fil, sw, ta, te are offered in the UI but not by the transcription list.
        for (tag in listOf("ar-EG", "bn-BD", "ur-PK", "fa-IR", "tl-PH", "fil-PH", "sw-KE", "ta-IN", "te-IN", "kk-KZ", "uz-UZ")) {
            assertNull(tag, LanguageSeed.seedFor(listOf(tag), backend))
        }
    }

    @Test fun unknownOrEmptyInputKeepsAuto() {
        assertNull(LanguageSeed.seedFor(emptyList(), backend))
        assertNull(LanguageSeed.seedFor(listOf(""), backend))
        assertNull(LanguageSeed.seedFor(listOf("und"), backend))
        assertNull(LanguageSeed.seedFor(listOf("klingon-1234"), backend))
        assertNull(LanguageSeed.seedFor(listOf("auto"), backend))
    }

    @Test fun onlyLanguagesOnTheSuppliedListAreSeeded() {
        // The built-in fallback list is a subset; a code outside whatever list is supplied is not seeded.
        assertEquals("ru", LanguageSeed.seedFor(listOf("ru-RU"), MeetingLanguages.FALLBACK_OPTIONS.map { it.code }))
        assertNull(LanguageSeed.seedFor(listOf("uk-UA"), MeetingLanguages.FALLBACK_OPTIONS.map { it.code }))
        assertNull(LanguageSeed.seedFor(listOf("ru-RU"), listOf("de", "fr")))
        assertNull(LanguageSeed.seedFor(listOf("ru-RU"), emptyList()))
    }

    @Test fun onlyTheFirstLanguageCounts() {
        assertNull(LanguageSeed.seedFor(listOf("en-US", "ru-RU"), backend))
        assertEquals("ru", LanguageSeed.seedFor(listOf("ru-RU", "en-US"), backend))
        // App UI language (listed first by effectiveLocaleTags) beats the phone language.
        assertEquals("es", LanguageSeed.seedFor(listOf("es", "en-US"), backend))
        assertNull(LanguageSeed.seedFor(listOf("en", "ru-RU"), backend))
        // First language unsupported: Auto, not the second language.
        assertNull(LanguageSeed.seedFor(listOf("ar-EG", "ru-RU"), backend))
    }

    // ---- decide: existing preference x server default x catalog ----

    @Test fun nothingIsDecidedWithoutTheBackendCatalog() {
        assertNull(LanguageSeed.decide(null, catalog(fromServer = false), listOf("ru-RU")))
        assertNull(LanguageSeed.decide(null, LanguageCatalog.FALLBACK, listOf("ru-RU")))
    }

    @Test fun firstRunRussianPhoneSeedsRussian() {
        assertEquals(Decision("ru", SOURCE_SEED, persist = true), LanguageSeed.decide(null, catalog(), listOf("ru-RU")))
    }

    @Test fun firstRunEnglishOrUnsupportedPhoneStaysAutoAndWritesNothing() {
        assertEquals(Decision("auto", null, persist = false), LanguageSeed.decide(null, catalog(), listOf("en-US")))
        assertEquals(Decision("auto", null, persist = false), LanguageSeed.decide(null, catalog(), listOf("ar-EG")))
        assertEquals(Decision("auto", null, persist = false), LanguageSeed.decide(null, catalog(), emptyList()))
    }

    @Test fun languageMissingFromThisCatalogIsNotSeeded() {
        assertEquals(
            Decision("auto", null, persist = false),
            LanguageSeed.decide(null, catalog(codes = backend - "ru"), listOf("ru-RU")),
        )
    }

    @Test fun aLanguageSavedOnTheBackendAlwaysWins() {
        assertEquals(Decision("es", SOURCE_USER, true), LanguageSeed.decide(null, catalog(serverDefault = "es"), listOf("ru-RU")))
        assertEquals(Decision("es", SOURCE_USER, true), LanguageSeed.decide(Stored("ru", SOURCE_SEED), catalog(serverDefault = "es"), listOf("ru-RU")))
        assertEquals(Decision("es", SOURCE_USER, true), LanguageSeed.decide(Stored("auto", null), catalog(serverDefault = "es"), listOf("ru-RU")))
        assertEquals(Decision("en", SOURCE_USER, true), LanguageSeed.decide(null, catalog(serverDefault = "en"), listOf("ru-RU")))
    }

    @Test fun aServerDefaultOutsideTheCatalogIsIgnoredLikeBefore() {
        // Stale or unknown backend value: treated as Auto, so a first run can still be seeded.
        assertEquals(Decision("ru", SOURCE_SEED, true), LanguageSeed.decide(null, catalog(serverDefault = "xx"), listOf("ru-RU")))
    }

    @Test fun existingSavedChoicesAreNeverSeededOver() {
        // Written by an older build (no source) or picked in the app: the previous behaviour, no seeding.
        assertEquals(Decision("auto", null, true), LanguageSeed.decide(Stored("auto", null), catalog(), listOf("ru-RU")))
        assertEquals(Decision("auto", SOURCE_USER, true), LanguageSeed.decide(Stored("auto", SOURCE_USER), catalog(), listOf("ru-RU")))
        assertEquals(Decision("auto", SOURCE_USER, true), LanguageSeed.decide(Stored("de", SOURCE_USER), catalog(), listOf("ru-RU")))
        assertEquals(Decision("auto", null, true), LanguageSeed.decide(Stored("en", null), catalog(), listOf("ru-RU")))
    }

    @Test fun aSeedIsKeptOnLaterVisits() {
        assertEquals(Decision("ru", SOURCE_SEED, persist = false), LanguageSeed.decide(Stored("ru", SOURCE_SEED), catalog(), listOf("en-US")))
        assertEquals(Decision("ru", SOURCE_SEED, persist = false), LanguageSeed.decide(Stored("ru", SOURCE_SEED), catalog(), listOf("ru-RU")))
    }

    @Test fun aSeedThatLeftTheCatalogFallsBackToAuto() {
        assertEquals(Decision("auto", SOURCE_SEED, true), LanguageSeed.decide(Stored("ru", SOURCE_SEED), catalog(codes = backend - "ru"), listOf("ru-RU")))
        assertEquals(Decision("auto", SOURCE_SEED, false), LanguageSeed.decide(Stored("auto", SOURCE_SEED), catalog(), listOf("ru-RU")))
    }

    // ---- end to end with the real store ----

    private fun manager() = PreferencesManager(PreferenceDataStoreFactory.create(scope = scope) { File(tmp.root, "p.preferences_pb") })

    /** What JoinMeetingViewModel does once the catalog is known. */
    private suspend fun visit(m: PreferencesManager, catalog: LanguageCatalog, tags: List<String>): String {
        val d = LanguageSeed.decide(m.meetingLanguageStored(), catalog, tags) ?: return "unchanged"
        if (d.persist) m.setMeetingLanguage(d.language, d.source)
        return d.language
    }

    @Test fun seedThenReopenThenUserPickWins() = runBlocking {
        val m = manager()
        assertNull(m.meetingLanguageStored())
        assertEquals("ru", visit(m, catalog(), listOf("ru-RU")))
        assertEquals(Stored("ru", SOURCE_SEED), m.meetingLanguageStored())
        assertEquals("ru", visit(m, catalog(), listOf("ru-RU")))
        // The person picks Auto: that is a choice, and it sticks even though the phone is Russian.
        m.setMeetingLanguage("auto", SOURCE_USER)
        assertEquals("auto", visit(m, catalog(), listOf("ru-RU")))
        assertEquals(Stored("auto", SOURCE_USER), m.meetingLanguageStored())
    }

    @Test fun englishPhoneNeverWritesAnything() = runBlocking {
        val m = manager()
        assertEquals("auto", visit(m, catalog(), listOf("en-US")))
        assertNull(m.meetingLanguageStored())
    }

    @Test fun existingUserWithASavedLanguageIsUntouched() = runBlocking {
        val m = manager()
        m.setMeetingLanguage("de") // an older build: value, no source
        // The backend holds de too (an older build saved it there when it was picked): de stays, no seed.
        assertEquals("de", visit(m, catalog(serverDefault = "de"), listOf("ru-RU")))
        assertEquals("de", m.meetingLanguageStored()!!.value)
    }
}
