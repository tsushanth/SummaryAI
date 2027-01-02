package com.kreativekoala.summaryai.service.activation

import com.kreativekoala.summaryai.data.MeetingLanguages
import java.net.URLDecoder

/**
 * Closed fields for the install-source / language funnel (docs/FUNNEL_BY_LANGUAGE.md). Everything here is pure and JVM-testable.
 * Off unless the build is made with -PfunnelFields=true (BuildConfig.FUNNEL_FIELDS_ENABLED); see ActivationBootstrap.
 *
 * Privacy: the Play install referrer string is reduced to ONE label from [InstallLabels.LABELS] and ONE optional campaign tag from
 * [InstallLabels.CAMPAIGN_TAGS]. The raw string, gclid and any other value stay in memory only for the length of the call.
 * Languages are base tags from closed lists. No country is read or sent by the app: the server derives it from the profile.
 */
object InstallLabels {
    /** Keep in step with INSTALL_LABELS in backend/src/services/activationEvents.ts and the fixture's `labels`. */
    val LABELS = setOf("none", "organic", "invite", "share", "web", "ads", "other")
    /** Keep in step with CAMPAIGN_TAGS in the backend and the fixture's `campaign_tags`. 'none' means no listed tag. */
    val CAMPAIGN_TAGS = setOf("exp100_m")
    const val NO_CAMPAIGN = "none"
    /** The fixed utm_medium the app sends with the label on the account link; the server drops anything else. */
    const val MEDIUM = "play_referrer"
    private const val MAX_CHARS = 1024

    data class Result(val label: String, val camp: String)

    private fun decode(s: String): String = try { URLDecoder.decode(s, "UTF-8") } catch (_: Throwable) { s }

    /**
     * Maps a raw Play referrer string to one label and one campaign tag. Never throws. Same scheme as RiddleVerse's
     * install-referrer reader. Play normally returns the `referrer` value decoded once; a value without `=` is decoded up to
     * twice before it is split, keys and values are decoded after the split, the first duplicate key wins. Rules, first match wins:
     *  1. utm_medium=invite                           -> invite
     *  2. utm_source=share or src=share               -> share
     *  3. a gclid parameter or utm_medium=cpc         -> ads
     *  4. utm_source=web                              -> web
     *  5. utm_source=google-play, utm_medium=organic  -> organic
     *  6. utm_source=(not set), utm_medium=(not set)  -> none
     *  7. anything else (including outreach links and a value over [MAX_CHARS] characters) -> other
     * A missing or blank string is `none`. The campaign is utm_campaign, lower-cased, only when it is exactly a listed tag.
     */
    fun parse(raw: String?): Result {
        return try {
            val text = raw?.trim().orEmpty()
            if (text.isEmpty()) return Result("none", NO_CAMPAIGN)
            if (text.length > MAX_CHARS) return Result("other", NO_CAMPAIGN)
            var s = text
            repeat(2) { if (!s.contains('=') && s.contains('%')) s = decode(s) }
            val kv = HashMap<String, String>()
            for (part in s.split('&')) {
                val i = part.indexOf('=')
                if (i <= 0) continue
                kv.putIfAbsent(decode(part.substring(0, i)).trim().lowercase(), decode(part.substring(i + 1)).trim().lowercase())
            }
            val medium = kv["utm_medium"]
            val source = kv["utm_source"]
            val label = when {
                medium == "invite" -> "invite"
                source == "share" || kv["src"] == "share" -> "share"
                kv.containsKey("gclid") || medium == "cpc" -> "ads"
                source == "web" -> "web"
                source == "google-play" && medium == "organic" -> "organic"
                source == "(not set)" && medium == "(not set)" -> "none"
                else -> "other"
            }
            val camp = kv["utm_campaign"]?.takeIf { it in CAMPAIGN_TAGS } ?: NO_CAMPAIGN
            Result(label, camp)
        } catch (_: Throwable) { Result("other", NO_CAMPAIGN) }
    }

    fun labelOf(raw: String?): String = parse(raw).label
}

object FunnelLanguages {
    /** Base tags of res/xml/locales_config.xml (region dropped). The backend keeps the same list and a test compares them. */
    val UI_LANGUAGES = setOf(
        "af", "am", "ar", "az", "be", "bg", "bn", "bs", "ca", "cs", "da", "de", "el", "en", "es", "et", "eu", "fa",
        "fi", "fr", "gl", "gu", "he", "hi", "hr", "hu", "hy", "id", "is", "it", "ja", "ka", "kk", "km", "kn", "ko",
        "ky", "lo", "lt", "lv", "mk", "ml", "mn", "mr", "ms", "my", "nb", "ne", "nl", "pa", "pl", "pt", "ro", "ru",
        "si", "sk", "sl", "sq", "sr", "sv", "sw", "ta", "te", "th", "tl", "tr", "uk", "ur", "uz", "vi", "zh", "zu",
    )
    private val ALIASES = mapOf("in" to "id", "fil" to "tl", "iw" to "he", "no" to "nb")

    /** The app's UI language as a base tag from [UI_LANGUAGES], else "other". */
    fun ui(tag: String?): String {
        val base = tag?.trim()?.lowercase()?.substringBefore('-')?.substringBefore('_').orEmpty()
        val code = ALIASES[base] ?: base
        return if (code in UI_LANGUAGES) code else "other"
    }

    /** The transcription language chosen for a meeting: "auto" or a lowercase base tag (the server checks it against its catalog). */
    fun rec(choice: String?): String = MeetingLanguages.normalize(choice)
}

/** What the tracker needs when the funnel fields are on. Null in the tracker means off: no code below runs. */
class FunnelHook(
    /** The app's current UI language tag (per-app language first). */
    val uiLanguageTag: () -> String?,
    /** Sends one anonymous step to the backend (RecordSteps in production). */
    val post: (name: String, props: Map<String, Any>) -> Unit,
) {
    fun uiLanguage(): String = FunnelLanguages.ui(uiLanguageTag())
}
