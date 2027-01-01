package com.kreativekoala.summaryai.push

import android.app.Application
import android.util.Log
import com.kreativekoala.badstate.testing.BadState
import com.kreativekoala.badstate.testing.BadStateMatrix
import com.kreativekoala.badstate.testing.BadStateSubject
import com.kreativekoala.badstate.testing.Failures
import com.kreativekoala.badstate.testing.Visible
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog
import java.io.IOException
import java.lang.reflect.Proxy

/**
 * Known MeetingMind bug (backlog 2026-12-29, h-643b0c6a69): sign-out's 3 s limit and leaving the app cancel the push-token
 * call mid-request. The registrar caught that cancellation as an ordinary failure: it logged "token delete failed: Job was
 * cancelled" and swallowed the cancellation, so the caller kept running as if nothing happened. Leaving must not count
 * as a failure, and the cancellation must go on up.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PushTokenCancelTest {

    private fun registrar(failure: () -> Throwable): PushTokenRegistrar {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, _, _ ->
            throw failure()
        } as SummaryAIApi
        return PushTokenRegistrar(api)
    }

    private fun failureLogs() = ShadowLog.getLogsForTag("PushToken").filter { it.type >= Log.WARN }

    private inner class TokenCall(private val delete: Boolean) : BadStateSubject {
        override fun arrange(state: BadState): Boolean {
            if (state != BadState.CANCELLED) return false
            ShadowLog.clear()
            return true
        }

        override fun act() {
            val r = registrar { Failures.cancelled() }
            runCatching { runBlocking { if (delete) r.unregister("tok") else r.register("tok") } }
        }

        override fun visible(): List<Visible> = emptyList() // no UI: push registration is silent by design

        override fun reportedFailures(): List<Throwable> = failureLogs().map { IllegalStateException(it.msg) }
    }

    @Test fun cancelledUploadIsNotAFailure() { BadStateMatrix { TokenCall(delete = false) }.assertAll(BadState.CANCELLED) }

    @Test fun cancelledDeleteIsNotAFailure() { BadStateMatrix { TokenCall(delete = true) }.assertAll(BadState.CANCELLED) }

    @Test fun cancellationGoesOnUp() {
        val r = registrar { Failures.cancelled() }
        var thrown: Throwable? = null
        try { runBlocking { r.register("tok") } } catch (e: CancellationException) { thrown = e }
        assertTrue("the caller must see its own cancellation", thrown is CancellationException)
    }

    @Test fun aRealFailureIsStillLoggedAndDropped() = runBlocking {
        ShadowLog.clear()
        registrar { IOException("offline") }.register("tok") // best effort: must not throw
        assertEquals(1, failureLogs().size)
    }
}
