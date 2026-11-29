package com.kreativekoala.summaryai.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

    @Test fun unsupportedLanguageErrorsFallBackToThePhoneLocaleOnce() {
        assertTrue(LiveCaptionLanguage.shouldFallBackToDeviceLocale(12, "ru", "en-US", false))
        assertTrue(LiveCaptionLanguage.shouldFallBackToDeviceLocale(13, "ru", "en-US", false))
        assertFalse("only once", LiveCaptionLanguage.shouldFallBackToDeviceLocale(13, "en-US", "en-US", true))
        assertFalse("already the phone locale", LiveCaptionLanguage.shouldFallBackToDeviceLocale(12, "en-US", "en-US", false))
        assertFalse("other errors are handled as before", LiveCaptionLanguage.shouldFallBackToDeviceLocale(7, "ru", "en-US", false))
        assertFalse(LiveCaptionLanguage.shouldFallBackToDeviceLocale(5, "ru", "en-US", false))
    }
}
