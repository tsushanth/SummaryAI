package com.kreativekoala.summaryai.push

import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import com.kreativekoala.summaryai.data.api.PushTokenRequest
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

/**
 * Sends this device's FCM token to the server (POST /api/push-tokens) so the meeting bot can tell the user when it waits
 * in a waiting room. Best effort: every failure is logged and dropped; the app works the same without push.
 */
@Singleton
class PushTokenRegistrar @Inject constructor(
    private val api: SummaryAIApi,
) {
    /** The current token, or null when Firebase cannot give one (no Play services, offline at first start). */
    suspend fun currentToken(): String? = suspendCancellableCoroutine { cont ->
        try {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (cont.isActive) cont.resume(if (task.isSuccessful) task.result else null)
            }
        } catch (e: Exception) {
            if (cont.isActive) cont.resume(null)
        }
    }

    /** Call while signed in: at app start and when Firebase rotates the token. */
    suspend fun register(token: String? = null) {
        val t = token ?: currentToken() ?: return
        try {
            val res = api.registerPushToken(PushTokenRequest(t))
            if (!res.isSuccessful) Log.w(TAG, "token upload answered ${res.code()}")
        } catch (e: CancellationException) {
            // The screen or sign-out that started this went away (or a timeout ended it): not a failure, and the caller's
            // cancellation must go on up instead of being swallowed here.
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "token upload failed: ${e.message}")
        }
    }

    /** Call before signing out, while the session still works, so the next account's pushes do not reach this one. */
    suspend fun unregister(token: String? = null) {
        val t = token ?: currentToken() ?: return
        try {
            api.deletePushToken(PushTokenRequest(t))
        } catch (e: CancellationException) {
            throw e // sign-out's time limit ran out, or it was cancelled: not a failed delete
        } catch (e: Exception) {
            Log.w(TAG, "token delete failed: ${e.message}")
        }
    }

    private companion object { const val TAG = "PushToken" }
}
