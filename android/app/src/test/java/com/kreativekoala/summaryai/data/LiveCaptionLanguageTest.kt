package com.kreativekoala.summaryai.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LiveCaptionLanguageTest {
    @Test fun autoOrNothingPickedUsesThePhoneLocale() {
        assertNull(LiveCaptionLanguage.tagFor("auto", "ru-RU"))
        assertNull(LiveCaptionLanguage.tagFor(null, "en-US"))
        assertNull(LiveCaptionLanguage.tagFor("", "en-US"))
        assertNull(LiveCaptionLanguage.tagFor("not a code", "en-US"))
    }

    @Test fun aPickedLanguageIsHonouredEvenWhenThePhoneDiffers() {
        assertEquals("ru", LiveCaptionLanguage.tagFor("ru", "en-US"))
        assertEquals("es", LiveCaptionLanguage.tagFor("es", "en-US"))
        assertEquals("hi", LiveCaptionLanguage.tagFor("hi", "en-IN"))
        assertEquals("ja", LiveCaptionLanguage.tagFor("ja", "en-US"))
    }

    @Test fun samePhoneLanguageKeepsTheRegionAndScript() {
        assertEquals("ru-RU", LiveCaptionLanguage.tagFor("ru", "ru-RU"))
        assertEquals("pt-PT", LiveCaptionLanguage.tagFor("pt", "pt-PT"))
        assertEquals("zh-Hant-TW", LiveCaptionLanguage.tagFor("zh", "zh-Hant-TW"))
        assertEquals("es-MX", LiveCaptionLanguage.tagFor("es", "es-MX"))
    }

    @Test fun legacyPhoneCodesStillMatch() {
        assertEquals("in-ID", LiveCaptionLanguage.tagFor("id", "in-ID"))
        assertEquals("iw-IL", LiveCaptionLanguage.tagFor("he", "iw-IL"))
        assertEquals("nb-NO", LiveCaptionLanguage.tagFor("no", "nb-NO"))
    }

    @Test fun ambiguousBareCodesGetADefaultVariant() {
        assertEquals("zh-CN", LiveCaptionLanguage.tagFor("zh", "en-US"))
        assertEquals("pt-BR", LiveCaptionLanguage.tagFor("pt", "en-US"))
        assertEquals("nb-NO", LiveCaptionLanguage.tagFor("no", "en-US"))
        assertEquals("he-IL", LiveCaptionLanguage.tagFor("he", "en-US"))
    }

    @Test fun regionIsDroppedFromThePickerValueBeforeMatching() {
        assertEquals("ru-RU", LiveCaptionLanguage.tagFor("ru-KZ", "ru-RU"))
    }

    @Test fun unsupportedLanguageErrorsFallBackToTheDefaultLocale() {
        assertEquals("en-US", LiveCaptionLanguage.Fallback("en-US").onError(12, "ru"))
        assertEquals("en-US", LiveCaptionLanguage.Fallback("en-US").onError(13, "ru"))
    }

    @Test fun theFallbackIsUsedOnlyOnce() {
        // Without this a phone that cannot recognise even its own locale restarts every 300 ms forever.
        val f = LiveCaptionLanguage.Fallback("en-US")
        assertEquals("en-US", f.onError(13, "ru"))
        assertNull(f.onError(13, "ru"))
        assertNull(f.onError(12, "ru"))
        assertNull(f.onError(13, "en-US"))
    }

    @Test fun aNewSessionGetsANewFallback() {
        val first = LiveCaptionLanguage.Fallback("en-US")
        first.onError(12, "ru")
        assertEquals("en-US", LiveCaptionLanguage.Fallback("en-US").onError(12, "ru"))
    }

    @Test fun noFallbackWhenAlreadyOnTheDefaultLocaleOrForOtherErrors() {
        val f = LiveCaptionLanguage.Fallback("en-US")
        assertNull(f.onError(12, "en-US"))
        assertNull(f.onError(7, "ru"))
        assertNull(f.onError(5, "ru"))
        assertNull(f.onError(11, "ru"))
        assertNull(f.onError(14, "ru"))
        // unrelated errors did not use up the single fallback
        assertEquals("en-US", f.onError(12, "ru"))
    }
}
