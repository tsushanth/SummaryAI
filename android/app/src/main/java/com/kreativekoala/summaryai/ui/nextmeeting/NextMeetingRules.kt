package com.kreativekoala.summaryai.ui.nextmeeting

import android.content.SharedPreferences
import com.kreativekoala.summaryai.domain.model.Meeting
import com.kreativekoala.summaryai.domain.model.MeetingStatus
import com.kreativekoala.summaryai.util.ServerTime
import java.time.Duration
import java.time.Instant

/** A summary of less than this is a try-out, not a meeting worth following up. */
const val GOOD_SUMMARY_MIN_SECONDS = 60

/** How long the summary is on screen first. Later than the Play review question (ReviewAsk), so the two do not arrive together. */
const val PROMPT_DELAY_MILLIS = 6_000L

/** What to offer after a good summary. */
sealed interface NextMeetingOffer {
    data class Record(val meeting: Meeting, val minutesLeft: Int?, val minutesLimit: Int?) : NextMeetingOffer
    data object ConnectCalendar : NextMeetingOffer
}

/**
 * The next meeting the bot could record: the earliest one that has not started, has a link and a start time. Null also
 * when the bot is already set to join any coming meeting: that person needs no prompt.
 */
fun nextMeetingToRecord(meetings: List<Meeting>, now: Instant): Meeting? {
    val coming = meetings
        .filter { it.status == MeetingStatus.SCHEDULED && !it.meetingUrl.isNullOrBlank() }
        .filter { ServerTime.allDayDate(it.startTime, it.endTime) == null }
        .mapNotNull { m -> ServerTime.parse(m.startTime)?.let { m to it } }
        .filter { (_, start) -> start.isAfter(now.plus(Duration.ofMinutes(5))) }
    if (coming.any { (m, _) -> m.autoJoin }) return null
    return coming.minByOrNull { (_, start) -> start }?.first
}

/**
 * Remembers that the prompt was shown, per account. Each kind is shown at most once, and any "Not now" ends it. Connecting
 * a calendar from the prompt allows the one follow-up that makes it useful: a meeting to record.
 */
class NextMeetingMemory(private val prefs: SharedPreferences) {
    fun mayOfferConnect(account: String) = state(account) == null
    fun mayOfferMeeting(account: String) = state(account) == null || state(account) == CONNECTING

    /** Still something that could be shown. */
    fun isOpen(account: String) = mayOfferMeeting(account)

    /** Shown counts as used, whatever the person does next. */
    fun shown(account: String) = save(account, DONE)
    fun connecting(account: String) = save(account, CONNECTING)
    fun dismissed(account: String) = save(account, DONE)

    private fun state(account: String) = prefs.getString(account, null)
    private fun save(account: String, value: String) = prefs.edit().putString(account, value).apply()

    companion object {
        const val PREFS_NAME = "mm_next_meeting"
        private const val CONNECTING = "connecting"
        private const val DONE = "done"
    }
}
