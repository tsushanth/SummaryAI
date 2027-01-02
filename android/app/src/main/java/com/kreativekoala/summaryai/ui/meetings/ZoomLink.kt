package com.kreativekoala.summaryai.ui.meetings

import java.net.URI

/**
 * A Zoom meeting link (/j/ or /my/ on zoom.us, zoom.com, zoomgov.com or any of their subdomains) without a pwd= passcode.
 * Advice only, never a block: personal rooms and meetings without a passcode are fine. Keep in step with web/src/lib/meetingLink.ts.
 */
object ZoomLink {
    private val hosts = listOf("zoom.us", "zoom.com", "zoomgov.com")
    private val meetingPath = Regex("^/(j|my)/", RegexOption.IGNORE_CASE)

    fun missingPasscode(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return false
        val withScheme = if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) trimmed else "https://$trimmed"
        val uri = try { URI(withScheme) } catch (_: Exception) { return false }
        val host = uri.host?.lowercase() ?: return false
        if (hosts.none { host == it || host.endsWith(".$it") }) return false
        if (!meetingPath.containsMatchIn(uri.rawPath ?: "")) return false
        val query = uri.rawQuery ?: return true
        return query.split('&').none { part ->
            val kv = part.split('=', limit = 2)
            kv[0].equals("pwd", ignoreCase = true) && kv.getOrNull(1).orEmpty().isNotEmpty()
        }
    }
}
