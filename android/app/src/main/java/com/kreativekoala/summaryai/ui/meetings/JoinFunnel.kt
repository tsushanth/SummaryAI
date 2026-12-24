package com.kreativekoala.summaryai.ui.meetings

import java.net.URI

/**
 * The Join Meeting funnel (activation_events, name `join_meeting_step`). The app sends screen_opened, link_pasted,
 * link_invalid and submitted; the server adds bot_scheduled / bot_failed. Only short codes leave the phone, never the link.
 */
object JoinFunnel {
    const val EVENT = "join_meeting_step"

    /** Meeting platform of a link, as a short code; `other` for anything we do not recognise. */
    fun platform(link: String): String {
        val host = host(link) ?: return "other"
        return when {
            host == "zoom.us" || host.endsWith(".zoom.us") || host == "zoom.com" || host.endsWith(".zoom.com") -> "zoom"
            host == "meet.google.com" -> "google_meet"
            host == "teams.microsoft.com" || host == "teams.live.com" -> "teams"
            host.endsWith(".webex.com") -> "webex"
            else -> "other"
        }
    }

    /** Why a link cannot be a meeting link (`not_url`, `unknown_platform`), or null when it looks fine. */
    fun invalidReason(link: String): String? = when {
        host(link) == null -> "not_url"
        platform(link) == "other" -> "unknown_platform"
        else -> null
    }

    private fun host(link: String): String? {
        val trimmed = link.trim()
        if (trimmed.isEmpty() || trimmed.contains(' ')) return null
        val withScheme = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) trimmed else "https://$trimmed"
        return runCatching { URI(withScheme).host?.lowercase() }.getOrNull()?.takeIf { it.contains('.') }
    }
}
