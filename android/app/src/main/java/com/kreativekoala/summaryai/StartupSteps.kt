package com.kreativekoala.summaryai

import android.os.SystemClock
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Times each step of Application.onCreate, so a launch ANR can be traced to the step that blocked the main thread.
 * [mark] ends the previous step and starts the next one. Step ids and milliseconds only, never content.
 */
class StartupSteps(private val nowMs: () -> Long = SystemClock::uptimeMillis) {
    /** The step running now, how long it has run, the whole start so far, and the finished steps ("paywall=12,firebase=30"). */
    data class Snapshot(val step: String, val stepMs: Long, val totalMs: Long, val finished: String)

    private val startedAt = nowMs()
    private var stepStartedAt = startedAt
    private var current: String? = null
    private val finished = mutableListOf<String>()
    private val done = CountDownLatch(1)

    @Synchronized fun mark(step: String) {
        endCurrent()
        current = step
    }

    /** Ends the last step, stops the watchdog and returns every step's time. */
    @Synchronized fun finish(): String {
        endCurrent()
        done.countDown()
        return finished.joinToString(",")
    }

    /** What is running now; null between steps and after [finish]. */
    @Synchronized fun snapshot(): Snapshot? = current?.let {
        val now = nowMs()
        Snapshot(it, now - stepStartedAt, now - startedAt, finished.joinToString(","))
    }

    /**
     * Calls [onSlow] once, off the main thread, if startup is still running after [limitMs]. It must not wait for
     * [finish]: in an ANR the system can kill the app before onCreate ever returns.
     */
    fun watch(limitMs: Long = SLOW_MS, onSlow: (Snapshot) -> Unit): Thread =
        Thread({
            if (!done.await(limitMs, TimeUnit.MILLISECONDS)) {
                try { snapshot()?.let(onSlow) } catch (_: Throwable) {}
            }
        }, "startup-watchdog").apply { isDaemon = true; start() }

    private fun endCurrent() {
        val now = nowMs()
        current?.let { finished += "$it=${now - stepStartedAt}" }
        current = null
        stepStartedAt = now
    }

    companion object {
        /** Below Android's 5 s input ANR limit, so the report has time to leave first. */
        const val SLOW_MS = 3_000L
    }
}
