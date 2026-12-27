package com.kreativekoala.summaryai.ui.livecaption

import android.speech.SpeechRecognizer

/**
 * One Live caption session's outcome, sent once as `live_caption_result` when the session ends (user stop, a real
 * recognizer failure that stops it, or leaving the screen). Props: got_text = any caption text appeared,
 * error = a fixed bucket ([ERROR_BUCKETS]). Never the caption text or the recognizer's message.
 */
class LiveCaptionSession {
    private var gotText = false
    private var error: String? = null
    private var finished = false

    fun onText(text: String) { if (text.isNotBlank()) gotText = true }

    fun onError(bucket: String?) { if (bucket != null && error == null) error = bucket }

    /** The event props the first time; null afterwards (one row per session). */
    @Synchronized
    fun finish(): Map<String, Any>? {
        if (finished) return null
        finished = true
        return mapOf("got_text" to gotText, "error" to (error ?: NONE))
    }

    companion object {
        const val NONE = "none"
        const val UNAVAILABLE = "unavailable"
        const val START_FAILED = "start_failed"
        const val LANGUAGE = "language"
        val ERROR_BUCKETS = setOf(
            NONE, "audio", "client", "permission", "network", "network_timeout", "server", "busy",
            LANGUAGE, UNAVAILABLE, START_FAILED, "other",
        )

        /** SpeechRecognizer error code -> fixed bucket. */
        fun bucketOf(code: Int): String = when (code) {
            SpeechRecognizer.ERROR_AUDIO -> "audio"
            SpeechRecognizer.ERROR_CLIENT -> "client"
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
            SpeechRecognizer.ERROR_NETWORK -> "network"
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network_timeout"
            SpeechRecognizer.ERROR_SERVER -> "server"
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> LANGUAGE
            else -> "other"
        }
    }
}
