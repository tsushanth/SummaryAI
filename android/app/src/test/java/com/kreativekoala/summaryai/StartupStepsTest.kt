package com.kreativekoala.summaryai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

class StartupStepsTest {
    @Volatile private var now = 100L
    private val steps = StartupSteps { now }

    @Test fun eachStepGetsItsOwnTime() {
        steps.mark("paywall"); now += 12
        steps.mark("firebase"); now += 30
        assertEquals(StartupSteps.Snapshot("firebase", 30, 42, "paywall=12"), steps.snapshot())
        assertEquals("paywall=12,firebase=30", steps.finish())
        assertNull(steps.snapshot())
    }

    @Test fun watchdogNamesTheStepThatIsStillRunning() {
        val reports = CopyOnWriteArrayList<StartupSteps.Snapshot>()
        steps.mark("firebase"); now += 5
        steps.mark("tiktok"); now += 4_000
        // finish() is never called, as in an ANR.
        val watchdog = steps.watch(limitMs = 1) { reports += it }
        watchdog.join(5_000)
        assertFalse(watchdog.isAlive)
        assertEquals(listOf(StartupSteps.Snapshot("tiktok", 4_000, 4_005, "firebase=5")), reports.toList())
    }

    @Test fun watchdogIsSilentWhenStartupFinishes() {
        val reports = CopyOnWriteArrayList<StartupSteps.Snapshot>()
        steps.mark("firebase")
        val watchdog = steps.watch(limitMs = 60_000) { reports += it }
        steps.finish()
        watchdog.join(5_000)
        assertFalse("finish() releases the watchdog", watchdog.isAlive)
        assertTrue(reports.isEmpty())
    }

    /** Every start in onCreate sits under its own mark, between watch and finish. */
    @Test fun everyStartInOnCreateIsMarked() {
        val app = File("src/main/java/com/kreativekoala/summaryai/MeetingMindApplication.kt").readText()
        val body = app.substring(app.indexOf("super.onCreate()"))
        val marks = Regex("startup\\.mark\\(\"([a-z_]+)\"\\)").findAll(body).toList()
        assertEquals("step ids are unique", marks.size, marks.map { it.groupValues[1] }.toSet().size)
        assertTrue(body.indexOf("startup.watch") in 0 until marks.first().range.first)
        val finish = body.indexOf("startup.finish()")
        val starts = Regex("\\.(init|initialize|restoreUserEmail|ensureChannel)\\(this|preserveFrameworkAppLocales\\(this").findAll(body)
            .map { it.range.first }.toList() + body.indexOf("Enjoy.init(")
        val owners = starts.map { at ->
            assertTrue(at in marks.first().range.first until finish)
            marks.last { it.range.first < at }.groupValues[1]
        }
        assertEquals("one start per mark", owners.size, owners.toSet().size)
    }
}
