package com.kreativekoala.summaryai.data

/**
 * A non-binding "meeting in <your language>?" suggestion for the Join Meeting screen.
 *
 * It never changes the picker, is never stored and is never sent: the picker stays on Auto until the person taps it,
 * and the tap is an ordinary pick. Why not a default: choosing a language on the Recall path pins the final transcript
 * to that language and makes live captions arrive minutes late, while Auto detects the language and keeps captions
 * fast (English), so Auto is right for mixed-language meetings and a language must be the person's decision.
 *
 * Shown only when ALL hold: the backend list was fetched (the built-in fallback never suggests); the picker is on Auto
 * and no language is saved on the backend; the first language of the app UI / phone is not English and is on the
 * backend list; and no later language on the phone is English (a bilingual phone such as [ru-RU, en-US] gets nothing,
 * because its owner may well be in English meetings).
 */
object LanguageSuggestion {
    /**
     * The code to suggest from [localeTags] (BCP-47, most preferred first: the app UI language when one is set, then the
     * phone's languages), or null. [supported] is the backend list.
     */
    fun suggestionFor(localeTags: List<String>, supported: Collection<String>): String? {
        val codes = localeTags.filter { it.isNotBlank() }.map { MeetingLanguages.normalize(it) }
        val first = codes.firstOrNull() ?: return null
        if (first == MeetingLanguages.AUTO || first == "en") return null
        if (codes.drop(1).any { it == "en" }) return null
        return first.takeIf { c -> supported.any { MeetingLanguages.normalize(it) == c } }
    }

    /** The suggestion for the screen as it is now, or null. [pickedThisVisit] hides it once the person has picked. */
    fun forJoin(choice: String?, catalog: LanguageCatalog, localeTags: List<String>, pickedThisVisit: Boolean = false): String? {
        if (pickedThisVisit || !catalog.fromServer) return null
        if (!MeetingLanguages.isAuto(choice)) return null
        // A language saved on the backend counts (one outside the list is treated as Auto, as the picker does).
        if (!MeetingLanguages.isAuto(catalog.defaultLanguage) && catalog.contains(catalog.defaultLanguage)) return null
        return suggestionFor(localeTags, catalog.languages.map { it.code })
    }
}

/**
 * The locale for Android's on-device live caption (the recognizer used while recording), from the language picker.
 * Auto (or nothing picked) = null = the app's/phone's default locale ([java.util.Locale.getDefault]), as before. A picked
 * language is used even when it differs from the phone: that is the point of the picker.
 */
object LiveCaptionLanguage {
    // Bare codes the recognizer may resolve to the wrong variant or reject.
    private val DEFAULT_TAGS = mapOf("zh" to "zh-CN", "pt" to "pt-BR", "no" to "nb-NO", "he" to "he-IL")

    /** [pickerChoice] is the stored picker value; [deviceTag] the default locale tag, e.g. "ru-RU". */
    fun tagFor(pickerChoice: String?, deviceTag: String): String? {
        val code = MeetingLanguages.normalize(pickerChoice)
        if (code == MeetingLanguages.AUTO) return null
        // Same language as the phone: keep the phone's region and script (pt-PT, zh-TW).
        if (MeetingLanguages.normalize(deviceTag) == code) return deviceTag
        return DEFAULT_TAGS[code] ?: code
    }

    // SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED / ERROR_LANGUAGE_UNAVAILABLE (API 31; the app's minSdk is 26).
    private const val ERROR_LANGUAGE_NOT_SUPPORTED = 12
    private const val ERROR_LANGUAGE_UNAVAILABLE = 13

    /**
     * Once per recognition session: on a "language not supported / unavailable" error, [onError] returns the default
     * locale to retry with; every later such error returns null (stop and show the error), so a phone that cannot
     * recognise even its own locale never loops.
     */
    class Fallback(private val deviceTag: String) {
        private var used = false

        /** The locale to retry with, or null to treat [error] as a failure. [current] is the locale that just failed. */
        fun onError(error: Int, current: String): String? {
            if (used || current == deviceTag) return null
            if (error != ERROR_LANGUAGE_NOT_SUPPORTED && error != ERROR_LANGUAGE_UNAVAILABLE) return null
            used = true
            return deviceTag
        }
    }
}
