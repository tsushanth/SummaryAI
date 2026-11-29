package com.kreativekoala.summaryai.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LanguageSuggestionTest {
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

    // ---- suggestionFor: phone locales x supported list ----

    @Test fun backendListHasThirtyFiveCodes() = assertEquals(35, backend.size)

    @Test fun suggestsEverySupportedNonEnglishPhoneLanguage() {
        for (code in backend - "en") assertEquals("phone $code", code, LanguageSuggestion.suggestionFor(listOf(code), backend))
    }

    @Test fun regionAndScriptTagsReduceToTheBackendCode() {
        assertEquals("ru", LanguageSuggestion.suggestionFor(listOf("ru-RU"), backend))
        assertEquals("es", LanguageSuggestion.suggestionFor(listOf("es-MX"), backend))
        assertEquals("pt", LanguageSuggestion.suggestionFor(listOf("pt-BR"), backend))
        assertEquals("hi", LanguageSuggestion.suggestionFor(listOf("hi-IN"), backend))
        assertEquals("zh", LanguageSuggestion.suggestionFor(listOf("zh-Hant-TW"), backend))
        assertEquals("fr", LanguageSuggestion.suggestionFor(listOf("fr_CA"), backend))
    }

    @Test fun legacyAndroidCodesMapToTheBackendCode() {
        assertEquals("id", LanguageSuggestion.suggestionFor(listOf("in-ID"), backend))
        assertEquals("he", LanguageSuggestion.suggestionFor(listOf("iw-IL"), backend))
        assertEquals("no", LanguageSuggestion.suggestionFor(listOf("nb-NO"), backend))
    }

    @Test fun englishGetsNoSuggestion() {
        assertNull(LanguageSuggestion.suggestionFor(listOf("en-US"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("en-GB"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("en"), backend))
    }

    @Test fun languagesTheBackendCannotTranscribeAreNeverSuggested() {
        for (tag in listOf("ar-EG", "bn-BD", "ur-PK", "fa-IR", "tl-PH", "fil-PH", "sw-KE", "ta-IN", "te-IN", "kk-KZ", "uz-UZ")) {
            assertNull(tag, LanguageSuggestion.suggestionFor(listOf(tag), backend))
        }
    }

    @Test fun unknownOrEmptyInputGetsNoSuggestion() {
        assertNull(LanguageSuggestion.suggestionFor(emptyList(), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf(""), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("und"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("klingon-1234"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("auto"), backend))
    }

    @Test fun onlyLanguagesOnTheSuppliedListAreSuggested() {
        val fallback = MeetingLanguages.FALLBACK_OPTIONS.map { it.code }
        assertEquals("ru", LanguageSuggestion.suggestionFor(listOf("ru-RU"), fallback))
        assertNull(LanguageSuggestion.suggestionFor(listOf("uk-UA"), fallback))
        assertNull(LanguageSuggestion.suggestionFor(listOf("ru-RU"), listOf("de", "fr")))
        assertNull(LanguageSuggestion.suggestionFor(listOf("ru-RU"), emptyList()))
    }

    @Test fun aBilingualPhoneWithEnglishAnywhereGetsNoSuggestion() {
        // The review's must-fix: [ru-RU, en-US] is a Russian speaker who may well be in English meetings.
        assertNull(LanguageSuggestion.suggestionFor(listOf("ru-RU", "en-US"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("ru-RU", "de-DE", "en-GB"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("en-US", "ru-RU"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("es-MX", "en"), backend))
    }

    @Test fun otherSecondLanguagesDoNotBlockTheSuggestion() {
        assertEquals("ru", LanguageSuggestion.suggestionFor(listOf("ru-RU", "de-DE"), backend))
        assertEquals("ru", LanguageSuggestion.suggestionFor(listOf("ru-RU", "ar-EG"), backend))
        // Only the first language is suggested; an unsupported first language suggests nothing.
        assertNull(LanguageSuggestion.suggestionFor(listOf("ar-EG", "ru-RU"), backend))
    }

    @Test fun appLanguageListedFirstDecides() {
        assertEquals("es", LanguageSuggestion.suggestionFor(listOf("es", "de-DE"), backend))
        assertNull(LanguageSuggestion.suggestionFor(listOf("en", "ru-RU"), backend))
    }

    // ---- forJoin: what the screen shows ----

    @Test fun suggestedOnlyWhileTheBackendListIsKnownAndNothingIsChosen() {
        assertEquals("ru", LanguageSuggestion.forJoin("auto", catalog(), listOf("ru-RU")))
        assertNull("fallback list", LanguageSuggestion.forJoin("auto", catalog(fromServer = false), listOf("ru-RU")))
        assertNull("fallback list", LanguageSuggestion.forJoin("auto", LanguageCatalog.FALLBACK, listOf("ru-RU")))
    }

    @Test fun nothingIsSuggestedOnceALanguageIsChosenOrSaved() {
        assertNull("picker on a language", LanguageSuggestion.forJoin("es", catalog(), listOf("ru-RU")))
        assertNull("backend default", LanguageSuggestion.forJoin("auto", catalog(serverDefault = "es"), listOf("ru-RU")))
        assertNull("backend default is the suggestion", LanguageSuggestion.forJoin("auto", catalog(serverDefault = "ru"), listOf("ru-RU")))
        assertNull("picked this visit", LanguageSuggestion.forJoin("auto", catalog(), listOf("ru-RU"), pickedThisVisit = true))
    }

    @Test fun anUnknownBackendDefaultStillCountsAsAuto() {
        assertEquals("ru", LanguageSuggestion.forJoin(null, catalog(serverDefault = "xx"), listOf("ru-RU")))
    }

    @Test fun suggestionNeverChangesTheCatalogOrTheChoice() {
        val c = catalog()
        LanguageSuggestion.forJoin("auto", c, listOf("ru-RU"))
        assertEquals("auto", c.defaultLanguage)
    }

    @Test fun languageMissingFromThisCatalogIsNotSuggested() {
        assertNull(LanguageSuggestion.forJoin("auto", catalog(codes = backend - "ru"), listOf("ru-RU")))
    }
}
