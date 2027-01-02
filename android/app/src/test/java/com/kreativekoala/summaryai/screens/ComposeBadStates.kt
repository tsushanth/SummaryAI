package com.kreativekoala.summaryai.screens

import android.os.Looper
import android.util.Log
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.core.app.ActivityOptionsCompat
import com.kreativekoala.badstate.testing.BadState
import com.kreativekoala.badstate.testing.BadStateSubject
import com.kreativekoala.badstate.testing.RobolectricBadStates
import com.kreativekoala.badstate.testing.Visible
import com.kreativekoala.badstate.testing.VisibleLog
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowLog
import java.util.concurrent.CancellationException

/**
 * A Compose screen as a [BadStateSubject]: what counts as "visible" is read from the screen itself (every text on it,
 * a loading marker for skeletons and spinners), plus anything that showed only for a moment while the tap played out
 * (a snackbar is recorded as a Message when it appeared and went again), toasts, and navigations the screen asked for.
 *
 * One state per test: a compose rule takes setContent once, so each @Test runs BadStateMatrix for a single state.
 * The clock is driven by hand after the content is set, so a 4-second snackbar is seen while it is up.
 */
abstract class ComposeBadStateSubject(protected val rule: ComposeContentTestRule) : BadStateSubject {
    protected val nav = VisibleLog()
    private var shown by mutableStateOf(true)
    private val transient = linkedSetOf<String>()

    /** Put fakes / the device into [state]; false when this screen has no such state. */
    abstract fun setUp(state: BadState): Boolean

    @Composable
    abstract fun Content()

    /** The tap or load under test. Default: nothing (the load the content started is the act; see [FakeApi.holdCalls]). */
    open fun trigger() {}

    /** Called when the screen is left (CANCELLED): clear its view models here. */
    open fun onLeft() {}

    /** Strings that mean "still loading" when present as a content description. */
    open val loadingDescriptions: Set<String> = setOf("Loading")

    /** Leave the screen, as Back or a tab switch does: the content goes away and [onLeft] clears its view models. */
    fun leaveScreen() {
        shown = false
        rule.waitForIdle()
        onLeft()
    }

    override fun arrange(state: BadState): Boolean {
        RobolectricBadStates.reset()
        ShadowLog.clear()
        if (!setUp(state)) return false
        rule.setContent { if (shown) Content() }
        rule.mainClock.autoAdvance = false
        pump(10)
        return true
    }

    override fun act() {
        trigger()
        val before = currentTexts()
        // ~6 s of frames: long enough for a network fake on another thread to answer and a snackbar to show.
        repeat(60) {
            pump(1)
            currentTexts().forEach { t -> if (t !in before) transient += t }
        }
        transient.removeAll(currentTexts().toSet())
    }

    override fun visible(): List<Visible> {
        val out = mutableListOf<Visible>()
        currentTexts().forEach { out += Visible.Screen(it) }
        if (isLoading()) out += Visible.Screen("loading")
        transient.forEach { out += Visible.Message(it) }
        out += RobolectricBadStates.seen()
        out += nav.all()
        return out.distinct()
    }

    /** Failures written to the log while the tap played out: a cancel logged as an error counts as reporting it. */
    override fun reportedFailures(): List<Throwable> = ShadowLog.getLogs()
        .filter { it.type >= Log.WARN && (it.throwable is CancellationException || it.msg.orEmpty().contains("cancel", ignoreCase = true)) }
        .map { it.throwable ?: IllegalStateException(it.msg) }

    private fun pump(frames: Int) {
        repeat(frames) {
            Thread.sleep(15) // let fakes on Dispatchers.IO answer
            shadowOf(Looper.getMainLooper()).idle()
            rule.mainClock.advanceTimeBy(100)
            rule.waitForIdle()
        }
    }

    private fun nodes() = if (!shown) emptyList() else runCatching {
        rule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false)
            .flatMap { root -> generateSequence(listOf(root)) { lvl -> lvl.flatMap { it.children }.takeIf { it.isNotEmpty() } }.flatten() }
    }.getOrDefault(emptyList())

    private fun currentTexts(): List<String> = nodes().flatMap { n ->
        n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }
    }.filter { it.isNotBlank() }.distinct()

    private fun isLoading(): Boolean = nodes().any { n ->
        n.config.contains(SemanticsProperties.ProgressBarRangeInfo) ||
            n.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { it in loadingDescriptions }
    }
}

/**
 * Answers every permission request with "refused", like Android does at once when the permission was refused for good
 * (no dialog is shown). Provide with LocalActivityResultRegistryOwner around the screen.
 */
class RefusingPermissionRegistry : ActivityResultRegistryOwner {
    var requests = 0
    override val activityResultRegistry: ActivityResultRegistry = object : ActivityResultRegistry() {
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            when (contract) {
                is ActivityResultContracts.RequestPermission -> { requests++; dispatchResult(requestCode, false) }
                is ActivityResultContracts.RequestMultiplePermissions -> {
                    requests++
                    dispatchResult(requestCode, (input as Array<*>).associate { it as String to false })
                }
                else -> dispatchResult(requestCode, null) // any other screen (a picker) was closed without a choice
            }
        }
    }

    @Composable
    fun Provide(content: @Composable () -> Unit) =
        CompositionLocalProvider(LocalActivityResultRegistryOwner provides this) { content() }
}
