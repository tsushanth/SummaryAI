package com.kreativekoala.summaryai.data.api

import okhttp3.Request
import okhttp3.RequestBody
import java.io.IOException

/**
 * Second route for the audio when the direct PUT to Supabase Storage fails at the connection level.
 *
 * Some mobile networks pass small requests to the storage host but stall large uploads (every Russian user whose
 * first upload never arrived in December 2026: sign-in and the API worked, the 0.5 MB PUT died after minutes). The
 * backend's PUT /api/uploads/relay takes the same bytes and the same signed URL and streams them on, so the
 * recording lands at the very path the direct upload would have used.
 */
object StorageRelay {
    const val PATH = "api/uploads/relay"
    const val URL_HEADER = "X-Storage-Upload-Url"

    /** True when the direct upload broke without an HTTP answer and the relay may get through. Never for a cancel. */
    fun worthRelaying(e: IOException): Boolean {
        if (Thread.currentThread().isInterrupted) return false
        return generateSequence<Throwable>(e) { it.cause }.take(4).none { it.message.equals("Canceled", ignoreCase = true) }
    }

    /** The relay request for the signed [storageUrl]. The auth header is added by the relay client. */
    fun request(apiBaseUrl: String, storageUrl: String, contentType: String, body: RequestBody): Request =
        Request.Builder()
            .url(apiBaseUrl.trimEnd('/') + "/" + PATH)
            .header(URL_HEADER, storageUrl)
            .header("Content-Type", contentType)
            .put(body)
            .build()
}
