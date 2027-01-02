package com.kreativekoala.summaryai.ui.meetings

import android.app.Activity
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.BuildConfig
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.LanguageCatalog
import com.kreativekoala.summaryai.data.LanguageSuggestion
import com.kreativekoala.summaryai.data.MeetingLanguages
import com.kreativekoala.summaryai.data.api.coaching.CoachingPersonaKey
import com.kreativekoala.summaryai.data.local.PreferencesManager
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.BotCapReachedException
import com.kreativekoala.summaryai.feedback.Trail
import com.kreativekoala.summaryai.data.repository.CoachingRepository
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.data.repository.buildBotCapMessage
import com.kreativekoala.summaryai.data.repository.TranscriptionLanguagesRepository
import com.kreativekoala.summaryai.service.BillingManager
import com.kreativekoala.summaryai.service.activation.FunnelLanguages
import com.kreativekoala.summaryai.service.activation.RecordSteps
import com.kreativekoala.summaryai.ui.coaching.ActiveCoachingSession
import com.kreativekoala.summaryai.util.ApiErrors
import com.kreativekoala.summaryai.util.appLocaleContext
import com.kreativekoala.summaryai.util.effectiveLocaleTags
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import javax.inject.Inject

data class JoinMeetingUiState(
    val meetingUrl: String = "",
    val botName: String = "",
    val isJoining: Boolean = false,
    val meetingJoined: Boolean = false,
    val joinedMeetingId: String? = null,
    val joinedRecordingId: String? = null,
    val error: String? = null,
    /** [error] is about the used-up monthly bot time. */
    val errorIsBotCap: Boolean = false,
    /** "auto" or a primary subtag; starts from the remembered default. */
    val transcriptionLanguage: String = MeetingLanguages.AUTO,
    /** Backend-owned list (short built-in list until it loads). */
    val languageCatalog: LanguageCatalog = LanguageCatalog.FALLBACK,
    /** A language to suggest (never applied until tapped), or null. See [LanguageSuggestion]. */
    val suggestedLanguage: String? = null,
    // Coaching state
    val coachingEnabled: Boolean = false,
    val coachingPersona: CoachingPersonaKey = CoachingPersonaKey.SalesDiscovery,
    val coachingCredits: Int = 0,
    val isLoadingCoachingCredits: Boolean = false,
    val coachingError: String? = null
)

@HiltViewModel
class JoinMeetingViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val meetingsRepository: MeetingsRepository,
    private val coachingRepository: CoachingRepository,
    private val activeCoachingSession: ActiveCoachingSession,
    private val billingManager: BillingManager,
    private val preferencesManager: PreferencesManager,
    private val languagesRepository: TranscriptionLanguagesRepository,
    private val funnel: BotAllowanceSource,
    private val sharedLinks: SharedMeetingLinkStore,
) : ViewModel() {

    /** A link was entered on this visit (link_pasted is counted once per visit). */
    private var linkCounted = false

    private var userPickedLanguage = false

    private val _uiState = MutableStateFlow(JoinMeetingUiState())
    val uiState: StateFlow<JoinMeetingUiState> = _uiState.asStateFlow()

    init {
        funnel.track(JoinFunnel.EVENT, "screen_opened")
        // A link shared into the app from Meet, Zoom, Teams, a browser...: fill it in. Joining stays a tap on Join.
        viewModelScope.launch {
            sharedLinks.pending.collect { shared ->
                if (shared == null) return@collect
                if (shared.isNotEmpty()) applySharedLink(shared)
                sharedLinks.consume(shared)
            }
        }
        viewModelScope.launch {
            // Local copy first (instant), then the backend's list and saved default.
            val saved = preferencesManager.meetingLanguage.first()
            if (!userPickedLanguage) _uiState.value = _uiState.value.copy(transcriptionLanguage = saved)
            val catalog = languagesRepository.refresh()
            _uiState.value = _uiState.value.copy(languageCatalog = catalog)
            val sync = if (userPickedLanguage) null else syncServerDefault(catalog, saved)
            if (sync != null) {
                _uiState.value = _uiState.value.copy(transcriptionLanguage = sync.language)
                if (sync.writeLocalCopy) preferencesManager.setMeetingLanguage(sync.language)
            }
            refreshSuggestion()
        }
        billingManager.onCoachingSubscriptionPurchased = { productId, purchaseToken ->
            viewModelScope.launch {
                _uiState.value = _uiState.value.copy(isLoadingCoachingCredits = true)
                runCatching { coachingRepository.verifyGooglePlayPurchase(productId, purchaseToken) }
                    .onSuccess { resp ->
                        _uiState.value = _uiState.value.copy(
                            isLoadingCoachingCredits = false,
                            coachingCredits = resp.balance,
                        )
                    }
                    .onFailure { e ->
                        _uiState.value = _uiState.value.copy(
                            isLoadingCoachingCredits = false,
                            coachingError = appLocaleContext(context).getString(R.string.coach_unlock_credits_failed, e.message.orEmpty()),
                        )
                    }
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        billingManager.onCoachingSubscriptionPurchased = null
    }

    fun updateMeetingUrl(url: String) {
        _uiState.value = _uiState.value.copy(meetingUrl = url)
        if (!linkCounted && url.isNotBlank()) {
            linkCounted = true
            funnel.track(JoinFunnel.EVENT, "link_pasted", mapOf("platform" to JoinFunnel.platform(url)))
        }
    }

    private fun applySharedLink(link: String) {
        _uiState.value = _uiState.value.copy(meetingUrl = link)
        // Same step as a paste (the server only takes known step names); `via` tells the two apart.
        linkCounted = true
        funnel.track(JoinFunnel.EVENT, "link_pasted", mapOf("platform" to JoinFunnel.platform(link), "via" to "share"))
    }

    fun updateBotName(name: String) {
        _uiState.value = _uiState.value.copy(botName = name)
    }

    /** Picks the language for this join and remembers it as the default (backend, with a local cache). */
    fun setTranscriptionLanguage(code: String) {
        val normalized = MeetingLanguages.normalize(code)
        userPickedLanguage = true
        _uiState.value = _uiState.value.copy(transcriptionLanguage = normalized, suggestedLanguage = null)
        viewModelScope.launch { persistLanguagePick(normalized, preferencesManager, languagesRepository) }
    }

    /** The person tapped the suggestion: exactly an ordinary pick of that language. */
    fun applySuggestedLanguage() {
        _uiState.value.suggestedLanguage?.let { setTranscriptionLanguage(it) }
    }

    private fun refreshSuggestion() {
        val state = _uiState.value
        _uiState.value = state.copy(
            suggestedLanguage = LanguageSuggestion.forJoin(
                choice = state.transcriptionLanguage,
                catalog = state.languageCatalog,
                localeTags = effectiveLocaleTags(),
                pickedThisVisit = userPickedLanguage,
            )
        )
    }

    fun joinMeeting() {
        val state = _uiState.value
        if (state.meetingUrl.isBlank()) return

        // Normalize URL - add https:// if no protocol specified
        val normalizedUrl = normalizeUrl(state.meetingUrl)
        // Counted, not enforced: the server is the judge of which links it can join.
        JoinFunnel.invalidReason(normalizedUrl)?.let { funnel.track(JoinFunnel.EVENT, "link_invalid", mapOf("reason" to it)) }
        // bot_scheduled / bot_failed are written by the server (POST /meetings/join); the app counts the tap only.
        funnel.track(JoinFunnel.EVENT, "submitted", mapOf("platform" to JoinFunnel.platform(normalizedUrl)))

        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isJoining = true, error = null)
            val joinStartMs = android.os.SystemClock.elapsedRealtime()

            val result = meetingsRepository.joinMeeting(
                joinUrl = normalizedUrl,
                botName = state.botName.ifBlank { null },
                transcriptionLanguage = joinLanguageValue(state)
            )
            // feedback/Trail.kt: outcome and a short code only (never the link or bot name).
            val joinError = result.exceptionOrNull()
            Trail.end(
                Trail.BOT_JOIN, android.os.SystemClock.elapsedRealtime() - joinStartMs, joinError,
                if (joinError is BotCapReachedException) "bot_cap" else null,
            )

            result.fold(
                onSuccess = { (meeting, recordingId) ->
                    preferencesManager.setLastMeetingLanguage(meeting.id, state.transcriptionLanguage)
                    // Funnel fields only (build flag): one anonymous step with the chosen transcription language (auto or a catalog code).
                    if (BuildConfig.FUNNEL_FIELDS_ENABLED) {
                        RecordSteps.step("join_meeting", "rec_lang" to FunnelLanguages.rec(state.transcriptionLanguage))
                    }
                    // Handed to the app-wide coach first: this screen (and its scope) closes as soon as we report the join.
                    if (state.coachingEnabled && recordingId != null) {
                        activeCoachingSession.start(meeting.id, recordingId, state.coachingPersona)
                    }
                    _uiState.value = _uiState.value.copy(
                        isJoining = false,
                        meetingJoined = true,
                        joinedMeetingId = meeting.id,
                        joinedRecordingId = recordingId
                    )
                },
                onFailure = { error ->
                    _uiState.value = _uiState.value.copy(
                        isJoining = false,
                        errorIsBotCap = error is BotCapReachedException,
                        error = if (error is BotCapReachedException) {
                            buildBotCapMessage(
                                resetsAt = error.resetsAt,
                                locale = java.util.Locale.getDefault(),
                                withDate = { date -> context.getString(R.string.error_bot_cap_reached, date) },
                                withoutDate = { context.getString(R.string.error_bot_cap_reached_no_date) }
                            )
                        } else {
                            ApiErrors.refusalMessage(error)
                                ?: ApiErrors.userMessage(context, error)
                                ?: context.getString(R.string.error_join_meeting_failed)
                        }
                    )
                }
            )
        }
    }

    /**
     * Omitted for Auto-detect (request body unchanged), unless the saved default on the backend is a
     * language: then "auto" must be explicit or the backend would apply that default. A choice that is no
     * longer on the backend list is dropped rather than risking a 400 on join.
     */
    private fun joinLanguageValue(state: JoinMeetingUiState): String? {
        val choice = if (state.languageCatalog.contains(state.transcriptionLanguage)) state.transcriptionLanguage else MeetingLanguages.AUTO
        return MeetingLanguages.requestValue(choice, state.languageCatalog.defaultLanguage.takeIf { state.languageCatalog.fromServer })
    }

    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    // ----- Coaching -----

    /** Idempotent free-tier claim + balance fetch. Call from the screen's launch. */
    fun loadCoachingState() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoadingCoachingCredits = true)
            runCatching { coachingRepository.claimFreeCredits() }
            val balance = runCatching { coachingRepository.getCredits().balance }.getOrDefault(0)
            _uiState.value = _uiState.value.copy(
                isLoadingCoachingCredits = false,
                coachingCredits = balance
            )
        }
    }

    fun setCoachingEnabled(enabled: Boolean) {
        _uiState.value = _uiState.value.copy(coachingEnabled = enabled)
    }

    fun setCoachingPersona(persona: CoachingPersonaKey) {
        _uiState.value = _uiState.value.copy(coachingPersona = persona)
    }

    fun clearCoachingError() {
        _uiState.value = _uiState.value.copy(coachingError = null)
    }

    /**
     * Launch Play's subscription purchase flow for the coaching IAP. Returns
     * true if the flow was launched. On purchase success the callback above
     * (init block) verifies with the backend + refreshes the credit balance.
     */
    fun purchaseCoachingSubscription(activity: Activity): Boolean {
        val launched = billingManager.purchaseCoachingSubscription(activity)
        if (!launched) {
            _uiState.value = _uiState.value.copy(
                coachingError = appLocaleContext(context).getString(R.string.coach_subscription_unavailable),
            )
        }
        return launched
    }

    /**
     * Normalize the meeting URL by adding https:// if no protocol is specified
     */
    private fun normalizeUrl(url: String): String {
        val trimmed = url.trim()
        return when {
            trimmed.startsWith("https://") || trimmed.startsWith("http://") -> trimmed
            else -> "https://$trimmed"
        }
    }
}

/** What a language pick does: remembered on this device, then saved as the default on the backend (best effort). */
internal suspend fun persistLanguagePick(
    code: String,
    preferences: PreferencesManager,
    languages: TranscriptionLanguagesRepository,
) {
    preferences.setMeetingLanguage(code)
    languages.saveDefault(code)
}

/** What the picker shows once the backend answered, and whether the local copy must change to match. */
internal data class ServerDefaultSync(val language: String, val writeLocalCopy: Boolean)

/**
 * The backend's saved default wins. The local copy is written only when it differs, so opening the screen on a device
 * with nothing saved and no backend default writes nothing. Null while the backend list is the built-in fallback.
 */
internal fun syncServerDefault(catalog: LanguageCatalog, localCopy: String): ServerDefaultSync? {
    if (!catalog.fromServer) return null
    val serverDefault = if (catalog.contains(catalog.defaultLanguage)) catalog.defaultLanguage else MeetingLanguages.AUTO
    return ServerDefaultSync(serverDefault, writeLocalCopy = serverDefault != localCopy)
}
