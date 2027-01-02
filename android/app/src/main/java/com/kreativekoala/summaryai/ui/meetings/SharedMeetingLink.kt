package com.kreativekoala.summaryai.ui.meetings

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * A meeting link shared into the app from another app (Meet, Zoom, Teams, a browser, a chat): the share sheet's text is
 * searched for a link, and Join Meeting opens with it filled in. Nothing joins on its own; the person still taps Join.
 * Any app can share any text here, so the text only ever fills the link field.
 */
object SharedMeetingLink {
    /** Longer text is cut before searching; a meeting invite is a few KB at most. */
    private const val MAX_TEXT = 20_000
    /** Same cap the field would accept from a paste in practice; anything longer is not a meeting link. */
    private const val MAX_LINK = 2_048
    private val edgePunctuation = charArrayOf('.', ',', ';', ':', '!', '?', ')', ']', '}', '>', '(', '[', '{', '<', '"', '\'', '`', '*')

    /** Paths that are a meeting rather than a page of the platform's site (an invite also links zoom.us/download). */
    private val zoomMeetingPath = Regex("^/(j|my|w|s|wc)/", RegexOption.IGNORE_CASE)
    private val teamsMeetingPath = Regex("^/(l/meetup-join|meet)/", RegexOption.IGNORE_CASE)
    private val meetCodePath = Regex("^/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}\\b|^/lookup/", RegexOption.IGNORE_CASE)

    private fun path(link: String): String {
        val withScheme = if (link.startsWith("http://", true) || link.startsWith("https://", true)) link else "https://$link"
        return runCatching { java.net.URI(withScheme).rawPath }.getOrNull().orEmpty()
    }

    private fun looksLikeMeeting(link: String): Boolean = when (JoinFunnel.platform(link)) {
        "zoom" -> zoomMeetingPath.containsMatchIn(path(link))
        "teams" -> teamsMeetingPath.containsMatchIn(path(link))
        "google_meet" -> meetCodePath.containsMatchIn(path(link))
        "webex" -> path(link).length > 1
        else -> false
    }

    /**
     * The link to fill in: the first meeting link of a platform we know, else the first link on such a platform's site,
     * else the first web link (the server judges it, as for a paste), else null. A link without a scheme gets https://.
     */
    fun extract(text: CharSequence?): String? {
        if (text.isNullOrBlank()) return null
        val tokens = text.take(MAX_TEXT).split(Regex("\\s+"))
            .map { it.trim(*edgePunctuation) }
            .filter { it.isNotEmpty() && it.length <= MAX_LINK }
        val link = tokens.firstOrNull { looksLikeMeeting(it) }
            ?: tokens.firstOrNull { it.contains('/') && JoinFunnel.platform(it) != "other" }
            ?: tokens.firstOrNull { it.startsWith("https://", true) || it.startsWith("http://", true) }
        return link?.let { if (it.startsWith("https://", true) || it.startsWith("http://", true)) it else "https://$it" }
    }
}

/**
 * Holds a share from the moment it opens the app until Join Meeting has filled it in (also across sign-in).
 * An empty string means a share with no link in it: Join Meeting still opens, with the field empty.
 */
@Singleton
class SharedMeetingLinkStore @Inject constructor() {
    private val _pending = MutableStateFlow<String?>(null)
    val pending: StateFlow<String?> = _pending.asStateFlow()

    /** Takes the shared text. A newer share replaces one not yet shown. */
    fun offer(sharedText: CharSequence?) {
        _pending.value = SharedMeetingLink.extract(sharedText) ?: ""
    }

    /** Clears the share that was filled in. A newer one that arrived meanwhile stays. */
    fun consume(shown: String) {
        _pending.compareAndSet(shown, null)
    }
}
