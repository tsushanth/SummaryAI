package com.kreativekoala.summaryai.service

import android.annotation.SuppressLint
import android.content.Context
import android.provider.Settings
import java.security.MessageDigest

/**
 * The id the server uses for "one guest summary per phone" (guest first summary, 2026-12-27).
 *
 * The raw Android ID never leaves the phone: the app sends sha256("meetingmind-guest:" + ANDROID_ID), and the server stores
 * only a sha256 of that. ANDROID_ID is per app signing key and survives a reinstall, so reinstalling does not give a
 * second guest summary. It changes after a factory reset (accepted; the server's per-IP and daily limits still apply).
 */
object GuestDevice {
    private const val PREFIX = "meetingmind-guest:"

    @SuppressLint("HardwareIds")
    fun id(context: Context): String {
        val androidId = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull().orEmpty().ifBlank { fallbackId(context) }
        return hash(androidId)
    }

    internal fun hash(androidId: String): String =
        MessageDigest.getInstance("SHA-256").digest((PREFIX + androidId).toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    /** No ANDROID_ID (very rare): a random id kept in app storage, so the server still sees one id per install. */
    private fun fallbackId(context: Context): String {
        val prefs = context.getSharedPreferences("mm_guest_device", Context.MODE_PRIVATE)
        return prefs.getString("id", null) ?: java.util.UUID.randomUUID().toString().also { prefs.edit().putString("id", it).apply() }
    }
}
