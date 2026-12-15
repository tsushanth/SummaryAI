package com.kreativekoala.summaryai.ui.nextmeeting

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.CalendarRepository
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import com.kreativekoala.summaryai.domain.model.Meeting
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import javax.inject.Inject

/** The calls the prompt needs. */
interface NextMeetingSource {
    /** Null when the calendars could not be read: then nothing is offered. */
    suspend fun calendars(): List<CalendarConnection>?
    /** Coming meetings after reading the calendar again. */
    suspend fun comingMeetings(): List<Meeting>
    /** Sets the bot to join this meeting. The server checks the bot minutes when it is time to join. */
    suspend fun record(meetingId: String): Boolean
}

class ServerNextMeetingSource @Inject constructor(
    private val calendar: CalendarRepository,
    private val meetings: MeetingsRepository,
) : NextMeetingSource {
    override suspend fun calendars() = calendar.getConnections().getOrNull()
    override suspend fun comingMeetings(): List<Meeting> {
        calendar.syncCalendar()
        return meetings.getUpcomingMeetings().getOrDefault(emptyList())
    }
    override suspend fun record(meetingId: String) = meetings.updateMeeting(meetingId, autoJoin = true).isSuccess
}

data class NextMeetingUiState(
    val offer: NextMeetingOffer? = null,
    val busy: Boolean = false,
    /** The meeting the bot was just set to join, until its message was shown. */
    val scheduled: Meeting? = null,
    val failed: Boolean = false,
)

/** After a good summary: record the next meeting too? Once, and the bot goes nowhere without a tap. */
@HiltViewModel
class NextMeetingViewModel internal constructor(
    private val allowance: BotAllowanceSource,
    private val source: NextMeetingSource,
    private val memory: NextMeetingMemory,
    private val account: () -> String?,
    private val now: () -> Instant,
) : ViewModel() {
    @Inject constructor(
        @ApplicationContext context: Context,
        allowance: BotAllowanceSource,
        source: NextMeetingSource,
        tokens: TokenManager,
    ) : this(
        allowance, source,
        NextMeetingMemory(context.getSharedPreferences(NextMeetingMemory.PREFS_NAME, Context.MODE_PRIVATE)),
        { tokens.userId }, Instant::now,
    )

    private val _uiState = MutableStateFlow(NextMeetingUiState())
    val uiState: StateFlow<NextMeetingUiState> = _uiState.asStateFlow()
    private var looking = false

    /** The person has had their own summary in front of them for [PROMPT_DELAY_MILLIS]. */
    fun onGoodSummary() {
        val user = account() ?: return
        if (looking || _uiState.value.offer != null || !memory.isOpen(user)) return
        looking = true
        viewModelScope.launch {
            try {
                val offer = find(user) ?: return@launch
                memory.shown(user)
                _uiState.update { it.copy(offer = offer) }
                track("shown", offer)
            } finally {
                looking = false
            }
        }
    }

    private suspend fun find(user: String): NextMeetingOffer? {
        val bot = allowance.allowance() ?: return null
        // Without bot time there is nothing honest to offer.
        if (!bot.nextMeetingPrompt || bot.usedUp) return null
        val calendars = source.calendars() ?: return null
        if (calendars.none { it.syncEnabled }) return NextMeetingOffer.ConnectCalendar.takeIf { memory.mayOfferConnect(user) }
        val meeting = nextMeetingToRecord(source.comingMeetings(), now()) ?: return null
        return NextMeetingOffer.Record(meeting, bot.remainingMinutes, bot.limitMinutes)
    }

    /** "Record this meeting". */
    fun record() {
        val offer = _uiState.value.offer as? NextMeetingOffer.Record ?: return
        if (_uiState.value.busy) return
        _uiState.update { it.copy(busy = true) }
        track("accepted", offer)
        viewModelScope.launch {
            val ok = source.record(offer.meeting.id)
            // The meeting id lets the counts tell whether the bot then joined.
            track(if (ok) "scheduled" else "schedule_failed", offer, "meeting" to offer.meeting.id)
            _uiState.update { it.copy(offer = null, busy = false, scheduled = offer.meeting.takeIf { ok }, failed = !ok) }
        }
    }

    /** "Connect Calendar": the caller opens the calendar screen. */
    fun connect() {
        val offer = _uiState.value.offer ?: return
        account()?.let(memory::connecting)
        track("accepted", offer)
        _uiState.update { it.copy(offer = null) }
    }

    fun dismiss() {
        val offer = _uiState.value.offer ?: return
        account()?.let(memory::dismissed)
        track("dismissed", offer)
        _uiState.update { it.copy(offer = null) }
    }

    fun messageShown() = _uiState.update { it.copy(scheduled = null, failed = false) }

    private fun track(step: String, offer: NextMeetingOffer, vararg more: Pair<String, Any>) {
        val variant = if (offer is NextMeetingOffer.Record) "record" else "connect"
        allowance.track("next_meeting_step", step, mapOf<String, Any>("variant" to variant) + more)
    }
}
