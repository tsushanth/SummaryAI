package com.kreativekoala.summaryai.feedback

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.kreativekoala.usersignal.AndroidSignalStores
import com.kreativekoala.usersignal.BusyReason
import com.kreativekoala.usersignal.HostState
import com.kreativekoala.usersignal.DenyReason
import com.kreativekoala.usersignal.DeviceInfo
import com.kreativekoala.usersignal.FieldMode
import com.kreativekoala.usersignal.FormConfig
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.Localized
import com.kreativekoala.usersignal.Option
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.PromptContext
import com.kreativekoala.usersignal.PromptHandle
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.Question
import com.kreativekoala.usersignal.QuestionType
import com.kreativekoala.usersignal.SignalConfig
import com.kreativekoala.usersignal.SignalEngine
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Signals
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.Transports
import com.kreativekoala.summaryai.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Exit and check-in questions (UserSignalKit, same server as ReadAloud: Supabase app_lifecycle.feedback, app id "meetingmind").
 *
 * - "Why are you leaving?" after account deletion, and when the user comes back from the subscription page
 *   (it never stands between the user and cancelling).
 * - "What kept you away?" on the first open after [RETURN_AFTER_DAYS] days or more away.
 * - "What is not working for you?" from the Settings "Send feedback" row.
 *
 * Each automatic or action question is shown at most once (maxShows = 1), always dismissible, and "Don't ask again" stops
 * all of them. Nothing identifies the person: no install id (sendSigId = false), no context keys, no account data. Only
 * the chosen option id, the optional note the user types, app version (+debug for debug builds), Android SDK and language.
 */
object ExitFeedback {
    const val APP_ID = "meetingmind"
    const val TRIGGER_DELETE = "delete_account"
    const val TRIGGER_CANCEL = "cancel_subscription"
    const val TRIGGER_SETTINGS = "settings_feedback"
    const val TRIGGER_RETURN = "return_after_inactivity"
    const val RETURN_AFTER_DAYS = 14L
    const val BASE_URL = "https://shufmkocfnjnlwshqrue.supabase.co/functions/v1/lifecycle"

    private const val PREFS = "exit_feedback"
    private const val KEY_LAST_OPEN = "last_open_ms"
    private const val KEY_PENDING_TRIGGER = "pending_trigger"
    private const val DAY_MS = 24L * 60 * 60 * 1000
    /** The kit keeps automatic questions quiet for the first 20 s of a session; ask just after that. */
    private const val RETURN_DELAY_MS = 25_000L

    /** The optional free-text note under each question (optional, the user types it). */
    private val NOTE_MODE = FieldMode.OPTIONAL

    private fun chips(id: String, prompt: String, options: List<Pair<String, String>>) = Question(
        id = id, type = QuestionType.CHIPS, prompt = Localized.en(prompt),
        options = options.map { (oid, label) -> Option(oid, Localized.en(label)) },
    )

    /** Why people leave this app. Option ids are what the server stores. */
    val LEAVING_REASONS: List<Pair<String, String>> = listOf(
        "not_working" to "It did not work well",
        "transcripts" to "Transcripts were not accurate",
        "summaries" to "Summaries were not useful",
        "price" to "The price",
        "other_app" to "I found another app",
        "not_needed" to "I do not need it now",
        "privacy" to "Privacy",
        "other" to "Something else",
    )

    val NOT_WORKING_REASONS: List<Pair<String, String>> = listOf(
        "recording" to "Recording",
        "transcripts" to "Transcription",
        "summaries" to "Summaries",
        "meeting_bot" to "Meeting bot",
        "price" to "The price",
        "missing_feature" to "Something is missing",
        "other" to "Something else",
    )

    val AWAY_REASONS: List<Pair<String, String>> = listOf(
        "was_broken" to "It was not working well", "forgot" to "I forgot about it",
        "other_app" to "I used another app", "busy" to "Just busy", "not_needed" to "I did not need it",
    )

    fun config(): SignalConfig = SignalConfig(
        app = APP_ID,
        forms = listOf(
            FormConfig(
                id = "exit_delete", family = FormFamily.EXIT, triggers = setOf(TRIGGER_DELETE),
                questions = listOf(chips("why_leaving", "Why are you leaving?", LEAVING_REASONS)),
                maxShows = 1, note = NOTE_MODE,
            ),
            FormConfig(
                id = "exit_cancel", family = FormFamily.EXIT, triggers = setOf(TRIGGER_CANCEL),
                questions = listOf(chips("why_cancel", "Why are you cancelling?", LEAVING_REASONS)),
                maxShows = 1, note = NOTE_MODE,
            ),
            FormConfig(
                id = "exit_settings", family = FormFamily.EXIT, triggers = setOf(TRIGGER_SETTINGS),
                questions = listOf(chips("not_working", "What is not working for you?", NOT_WORKING_REASONS)),
                maxShows = 3, note = NOTE_MODE,
            ),
            FormConfig(
                id = "return_after_gap", family = FormFamily.RETURN, triggers = setOf(TRIGGER_RETURN),
                questions = listOf(chips("kept_away", "Welcome back. What kept you away?", AWAY_REASONS)),
                maxShows = 1, note = NOTE_MODE,
            ),
        ),
        ctxKeys = emptyList(),
        sendSigId = false,
    )

    private val _pending = MutableStateFlow<PromptHandle?>(null)
    val pending: StateFlow<PromptHandle?> = _pending.asStateFlow()

    /** Set by the app: true while it is in the middle of something (a task running, a recording). Holds back the automatic question. */
    @Volatile var busy: () -> Boolean = { false }

    @Volatile private var signals: Signals? = null
    @Volatile private var returnDue = false
    @Volatile private var visible = false
    private val main = Handler(Looper.getMainLooper())

    /** For tests: build the engine over any stores and transport. */
    fun create(stores: SignalStores, transport: Transport, device: DeviceInfo = DeviceInfo()): Signals =
        SignalEngine(
            config = config(), stores = stores, transport = transport, device = device,
            host = HostState { if (busy()) setOf(BusyReason.RECORDING) else emptySet() },
        )

    /** "1.2.3" in release, "1.2.3+debug" in debug builds, so test answers are easy to tell apart (and delete). */
    fun versionLabel(versionName: String, debug: Boolean): String = if (debug) "$versionName+debug" else versionName

    /** Whole days between two opens, or null when there was no earlier open. */
    fun daysAway(lastOpenMs: Long, nowMs: Long): Long? =
        if (lastOpenMs <= 0L || nowMs < lastOpenMs) null else (nowMs - lastOpenMs) / DAY_MS

    private fun engine(context: Context): Signals? {
        signals?.let { return it }
        return synchronized(this) {
            signals ?: try {
                create(
                    stores = AndroidSignalStores.create(context.applicationContext, "exit_feedback_signals"),
                    transport = Transports.create(BASE_URL, BuildConfig.EXIT_FEEDBACK_KEY),
                    device = DeviceInfo(
                        appVersion = versionLabel(BuildConfig.VERSION_NAME, BuildConfig.DEBUG),
                        osSdk = Build.VERSION.SDK_INT,
                        locale = java.util.Locale.getDefault().toLanguageTag(),
                    ),
                ).also { signals = it }
            } catch (_: Throwable) {
                null
            }
        }
    }

    /** Call from the main Activity's onCreate when savedInstanceState == null (a fresh launch, not a rotation). */
    fun onColdStart(context: Context) {
        val e = engine(context) ?: return
        try { e.onSessionStart() } catch (_: Throwable) {}
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val away = daysAway(prefs.getLong(KEY_LAST_OPEN, 0L), now)
        prefs.edit().putLong(KEY_LAST_OPEN, now).apply()
        returnDue = away != null && away >= RETURN_AFTER_DAYS
        flushAsync()
        if (returnDue) main.postDelayed({ tryReturn() }, RETURN_DELAY_MS)
    }

    /** Call from the main Activity's onResume / onPause. Nothing is ever raised while the app is in the background. */
    fun onVisible(context: Context, isVisible: Boolean) {
        visible = isVisible
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!isVisible) {
            prefs.edit().putLong(KEY_LAST_OPEN, System.currentTimeMillis()).apply()
            return
        }
        val pendingTrigger = prefs.getString(KEY_PENDING_TRIGGER, null)
        if (pendingTrigger != null) {
            prefs.edit().remove(KEY_PENDING_TRIGGER).apply()
            engine(context)
            request(pendingTrigger, FormFamily.EXIT, Origin.USER_ACTION)
        } else if (returnDue) {
            tryReturn()
        }
    }

    /** The user is about to open the store's subscription page (cancel / manage). The question waits until they come back. */
    fun onSubscriptionPageOpened(context: Context) = askOnReturn(context, TRIGGER_CANCEL)

    /** The user is about to open the account deletion web page. The question waits until they come back. */
    fun onDeleteAccountPageOpened(context: Context) = askOnReturn(context, TRIGGER_DELETE)

    private fun askOnReturn(context: Context, trigger: String) {
        engine(context)
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PENDING_TRIGGER, trigger).apply()
    }

    /** The account was deleted. */
    fun onAccountDeleted(context: Context) {
        engine(context)
        request(TRIGGER_DELETE, FormFamily.EXIT, Origin.USER_ACTION)
    }

    /**
     * The user tapped "Send feedback" in Settings. Returns whether the form opened; when it did not (another question is
     * showing, a recording is running, or the engine could not start) the caller tells the user instead of doing nothing.
     */
    fun onSettingsFeedback(context: Context): Boolean {
        val e = engine(context)
        val r = request(TRIGGER_SETTINGS, FormFamily.EXIT, Origin.USER_REQUESTED)
        if (e == null) {
            // i18n-ok: failure report, never shown
            com.kreativekoala.summaryai.FailureReporter.failure("settings_feedback", message = "Feedback engine unavailable")
        }
        return r is PromptResult.Granted
    }

    fun finished(handle: PromptHandle) {
        if (_pending.value === handle) _pending.value = null
        flushAsync()
    }

    /** True once one of these questions was granted, or another in-app question ("Enjoying?") showed, in this process. */
    @Volatile var promptThisProcess = false
        private set

    /** Another in-app question showed this process: the automatic check-in waits for a later session. */
    fun noteOtherPromptShown() { promptThisProcess = true }

    private fun tryReturn() {
        if (!returnDue || !visible || promptThisProcess) return
        when (val r = request(TRIGGER_RETURN, FormFamily.RETURN, Origin.AUTOMATIC)) {
            is PromptResult.Granted -> returnDue = false
            is PromptResult.Denied -> if (r.reason !in TRANSIENT) returnDue = false
            null -> returnDue = false
        }
    }

    private val TRANSIENT = setOf(
        DenyReason.SESSION_QUIET, DenyReason.NAVIGATION_QUIET, DenyReason.PERMISSION_QUIET,
        DenyReason.HOST_BUSY, DenyReason.PROMPT_ACTIVE,
    )

    private fun request(trigger: String, family: FormFamily, origin: Origin): PromptResult? {
        val e = signals ?: return null
        val r = try { e.requestPrompt(trigger, origin, family, PromptContext()) } catch (_: Throwable) { return null }
        if (r is PromptResult.Granted) {
            promptThisProcess = true
            _pending.value?.ignore()
            _pending.value = r.handle
        }
        return r
    }

    private fun flushAsync() {
        val e = signals ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
    }
}
