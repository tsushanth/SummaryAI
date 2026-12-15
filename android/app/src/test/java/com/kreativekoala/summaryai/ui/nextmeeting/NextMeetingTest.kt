package com.kreativekoala.summaryai.ui.nextmeeting

import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.PlanConfirmation
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import com.kreativekoala.summaryai.domain.model.Meeting
import com.kreativekoala.summaryai.domain.model.MeetingStatus
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant

@OptIn(ExperimentalCoroutinesApi::class)
class NextMeetingTest {
    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())
    @After fun tearDown() = Dispatchers.resetMain()

    private val now = Instant.parse("2026-12-15T12:00:00Z")
    private fun meeting(
        id: String, start: String?, end: String? = null, autoJoin: Boolean = false,
        url: String? = "https://meet.google.com/a", status: MeetingStatus = MeetingStatus.SCHEDULED,
    ) = Meeting(id, "Google Meet Meeting", url, "google_meet", start, end, status, null, autoJoin, null)
    private val tomorrow = meeting("tomorrow", "2026-12-16T15:00:00+00:00")
    private val later = meeting("later", "2026-12-18T15:00:00+00:00")

    private val on = BotAllowance(nextMeetingPrompt = true, tier = "free", limitMinutes = 120, remainingMinutes = 75)
    private val calendar = CalendarConnection("c", "google", null, syncEnabled = true, lastSyncedAt = null)

    private class Allowance(var answer: BotAllowance?) : BotAllowanceSource {
        val steps = mutableListOf<String>()
        override suspend fun allowance() = answer
        override suspend fun confirm(productId: String, purchaseToken: String) = PlanConfirmation.NotConfirmed
        override fun track(name: String, step: String, props: Map<String, Any>) {
            assertEquals("next_meeting_step", name)
            steps += "$step:${props["variant"]}" + (props["meeting"]?.let { ":$it" } ?: "")
        }
    }

    private class Source(var calendars: List<CalendarConnection>?, var meetings: List<Meeting> = emptyList(), var works: Boolean = true) : NextMeetingSource {
        val recorded = mutableListOf<String>()
        override suspend fun calendars() = calendars
        override suspend fun comingMeetings() = meetings
        override suspend fun record(meetingId: String) = works.also { recorded += meetingId }
    }

    private fun vm(allowance: Allowance, source: Source, memory: NextMeetingMemory = NextMeetingMemory(FakeSharedPreferences()), user: String? = "u1") =
        NextMeetingViewModel(allowance, source, memory, { user }, { now })

    @Test fun picksTheEarliestMeetingTheBotCanJoin() {
        val meetings = listOf(
            later, tomorrow,
            meeting("started", "2026-12-15T11:30:00+00:00"),
            meeting("about to start", "2026-12-15T12:03:00+00:00"),
            meeting("no link", "2026-12-15T14:00:00+00:00", url = null),
            meeting("no time", null),
            meeting("all day", "2026-12-16T00:00:00+00:00", "2026-12-17T00:00:00+00:00"),
            meeting("failed", "2026-12-15T15:00:00+00:00", status = MeetingStatus.CANCELLED),
        )
        assertEquals("tomorrow", nextMeetingToRecord(meetings, now)?.id)
        assertNull(nextMeetingToRecord(emptyList(), now))
        assertNull("the bot already joins one", nextMeetingToRecord(listOf(tomorrow, later.copy(autoJoin = true)), now))
    }

    @Test fun switchedOffNothingHappensAndTheOnceIsNotUsedUp() = runTest {
        val memory = NextMeetingMemory(FakeSharedPreferences())
        for (answer in listOf(null, BotAllowance(), on.copy(nextMeetingPrompt = false), on.copy(remainingMinutes = 0))) {
            val allowance = Allowance(answer)
            val vm = vm(allowance, Source(listOf(calendar), listOf(tomorrow)), memory)
            vm.onGoodSummary()
            assertNull(vm.uiState.value.offer)
            assertTrue(allowance.steps.isEmpty())
        }
        assertTrue(memory.mayOfferConnect("u1"))
    }

    @Test fun noBotIsSentUntilThePersonTaps() = runTest {
        val allowance = Allowance(on)
        val source = Source(listOf(calendar), listOf(later, tomorrow))
        val vm = vm(allowance, source)
        vm.onGoodSummary()
        assertEquals(NextMeetingOffer.Record(tomorrow, 75, 120), vm.uiState.value.offer)
        assertTrue(source.recorded.isEmpty())
        vm.record()
        vm.record()
        assertEquals(listOf("tomorrow"), source.recorded)
        assertEquals(tomorrow, vm.uiState.value.scheduled)
        assertEquals(listOf("shown:record", "accepted:record", "scheduled:record:tomorrow"), allowance.steps)
    }

    @Test fun dismissingSendsNothingAndEndsIt() = runTest {
        val memory = NextMeetingMemory(FakeSharedPreferences())
        val allowance = Allowance(on)
        val source = Source(listOf(calendar), listOf(tomorrow))
        val first = vm(allowance, source, memory)
        first.onGoodSummary()
        first.dismiss()
        val second = vm(allowance, source, memory)
        second.onGoodSummary()
        assertNull(second.uiState.value.offer)
        assertTrue(source.recorded.isEmpty())
        assertEquals(listOf("shown:record", "dismissed:record"), allowance.steps)
    }

    @Test fun shownOnceEvenWhenIgnoredButEachAccountHasItsOwn() = runTest {
        val memory = NextMeetingMemory(FakeSharedPreferences())
        val source = Source(listOf(calendar), listOf(tomorrow))
        vm(Allowance(on), source, memory).onGoodSummary()
        val again = vm(Allowance(on), source, memory).also { it.onGoodSummary() }
        assertNull(again.uiState.value.offer)
        val other = vm(Allowance(on), source, memory, user = "u2").also { it.onGoodSummary() }
        assertTrue(other.uiState.value.offer is NextMeetingOffer.Record)
        assertNull(vm(Allowance(on), source, memory, user = null).also { it.onGoodSummary() }.uiState.value.offer)
    }

    @Test fun connectingACalendarLeadsToOneMeetingOffer() = runTest {
        val allowance = Allowance(on)
        val source = Source(emptyList(), listOf(tomorrow))
        val vm = vm(allowance, source)
        vm.onGoodSummary()
        assertEquals(NextMeetingOffer.ConnectCalendar, vm.uiState.value.offer)
        vm.connect()
        // Came back without connecting: not asked again.
        vm.onGoodSummary()
        assertNull(vm.uiState.value.offer)
        source.calendars = listOf(calendar)
        vm.onGoodSummary()
        assertEquals(NextMeetingOffer.Record(tomorrow, 75, 120), vm.uiState.value.offer)
        vm.dismiss()
        vm.onGoodSummary()
        assertNull(vm.uiState.value.offer)
    }

    @Test fun aConnectedCalendarWithoutMeetingsShowsNothingAndWaits() = runTest {
        val source = Source(listOf(calendar))
        val vm = vm(Allowance(on), source)
        vm.onGoodSummary()
        assertNull(vm.uiState.value.offer)
        source.meetings = listOf(tomorrow)
        vm.onGoodSummary()
        assertTrue(vm.uiState.value.offer is NextMeetingOffer.Record)
    }

    @Test fun unreadableCalendarsAreNotTakenForNoCalendar() = runTest {
        val vm = vm(Allowance(on), Source(calendars = null))
        vm.onGoodSummary()
        assertNull(vm.uiState.value.offer)
    }

    @Test fun aFailureIsSaid() = runTest {
        val allowance = Allowance(on)
        val vm = vm(allowance, Source(listOf(calendar), listOf(tomorrow), works = false))
        vm.onGoodSummary()
        vm.record()
        assertTrue(vm.uiState.value.failed)
        assertNull(vm.uiState.value.scheduled)
        assertEquals("schedule_failed:record:tomorrow", allowance.steps.last())
    }
}
