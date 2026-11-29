package com.kreativekoala.summaryai.data

/**
 * First-run default for the transcription language: the person's own language when the backend can transcribe it.
 *
 * Why: MeetingMind's default is "Auto", which on the meeting-bot path means English low-latency captions, so a Russian
 * speaker who never opens the picker gets English-tuned live captions. The Join Meeting screen now starts on the
 * phone/app language when (and only when) all of these hold:
 *  - the backend catalog was fetched (its list is the supported list; the built-in fallback list is never used to seed),
 *  - the picker has never been touched on this device (no stored value) and no language is saved on the backend,
 *  - the first language of the app UI / phone is not English and is on the catalog.
 * Otherwise nothing changes: English and unsupported languages keep Auto, and a stored value is never replaced.
 *
 * Stored values carry a [source] so a seed can be told from a choice: [SOURCE_USER] (picked in the app, or a default
 * saved on the backend), [SOURCE_SEED] (set here), or null (written by an older build: kept as the person's choice).
 */
object LanguageSeed {
    const val SOURCE_USER = "user"
    const val SOURCE_SEED = "seed"

    /** What the device holds for the picker: [value] ("auto" or a code) and where it came from. Null = never written. */
    data class Stored(val value: String, val source: String?)

    /** [language] to show; [source] to store with it; [persist] false when nothing needs writing. */
    data class Decision(val language: String, val source: String?, val persist: Boolean)

    /**
     * The code to seed from [localeTags] (BCP-47 tags, most preferred first: the app UI language when one is set,
     * then the phone's languages), or null for Auto. Only the first tag counts: someone whose first language is
     * English keeps Auto even if Russian is their second. [supported] is the backend list.
     */
    fun seedFor(localeTags: List<String>, supported: Collection<String>): String? {
        val first = localeTags.firstOrNull { it.isNotBlank() } ?: return null
        val code = MeetingLanguages.normalize(first)
        if (code == MeetingLanguages.AUTO || code == "en") return null
        return code.takeIf { c -> supported.any { MeetingLanguages.normalize(it) == c } }
    }

    /**
     * What the Join Meeting picker should start on once the backend catalog is known; null when the catalog is
     * the built-in fallback (keep what is shown: the saved backend default is unknown).
     */
    fun decide(stored: Stored?, catalog: LanguageCatalog, localeTags: List<String>): Decision? {
        if (!catalog.fromServer) return null
        val serverDefault = MeetingLanguages.normalize(catalog.defaultLanguage)
        // A language saved on the backend (picked here, on the web or on another device) always wins.
        if (serverDefault != MeetingLanguages.AUTO && catalog.contains(serverDefault)) {
            return Decision(serverDefault, SOURCE_USER, persist = true)
        }
        if (stored == null) {
            val seed = seedFor(localeTags, catalog.languages.map { it.code })
            return if (seed != null) Decision(seed, SOURCE_SEED, persist = true)
            else Decision(MeetingLanguages.AUTO, null, persist = false)
        }
        if (stored.source == SOURCE_SEED) {
            val value = MeetingLanguages.normalize(stored.value)
            return if (value != MeetingLanguages.AUTO && catalog.contains(value)) {
                Decision(value, SOURCE_SEED, persist = false)
            } else {
                Decision(MeetingLanguages.AUTO, SOURCE_SEED, persist = value != MeetingLanguages.AUTO)
            }
        }
        // A choice, or a value written by an older build: unchanged behaviour (the backend default, here Auto, applies).
        return Decision(MeetingLanguages.AUTO, stored.source, persist = true)
    }
}

/**
 * The locale for Android's on-device live caption (the recognizer used while recording), from the language picker.
 * Auto (or nothing picked) = null = the phone's default locale, as before. A picked language is used even when it
 * differs from the phone: that is the point of the picker.
 */
object LiveCaptionLanguage {
    // Bare codes the recognizer may resolve to the wrong variant or reject.
    private val DEFAULT_TAGS = mapOf("zh" to "zh-CN", "pt" to "pt-BR", "no" to "nb-NO", "he" to "he-IL")

    /** [pickerChoice] is the stored picker value; [deviceTag] the phone's default locale tag, e.g. "ru-RU". */
    fun tagFor(pickerChoice: String?, deviceTag: String): String? {
        val code = MeetingLanguages.normalize(pickerChoice)
        if (code == MeetingLanguages.AUTO) return null
        // Same language as the phone: keep the phone's region and script (pt-PT, zh-TW).
        if (MeetingLanguages.normalize(deviceTag) == code) return deviceTag
        return DEFAULT_TAGS[code] ?: code
    }

    /** Errors 12 (language not supported) and 13 (language unavailable): try the phone's locale once instead of failing. */
    fun shouldFallBackToDeviceLocale(error: Int, current: String, deviceTag: String, alreadyFellBack: Boolean): Boolean =
        !alreadyFellBack && (error == 12 || error == 13) && current != deviceTag
}
