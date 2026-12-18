package com.kreativekoala.summaryai.ui.botplan

import android.app.Activity
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.PlanConfirmation
import com.kreativekoala.summaryai.service.BotPlanPurchases
import com.kreativekoala.summaryai.service.StoreAnswer
import com.kreativekoala.summaryai.service.WinbackOffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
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

@OptIn(ExperimentalCoroutinesApi::class)
class BotPlanWinbackTest {
    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())
    @After fun tearDown() = Dispatchers.resetMain()

    private val usedUp = BotAllowance(
        enabled = true, tier = "free", limitMinutes = 120, remainingMinutes = 0,
        resetsAt = "2027-01-01T00:00:00.000Z", freeMinutes = 120, planMinutes = 480, productId = "monthly",
    )
    private val terms = WinbackOffer.Terms(14, "$14.99", "wb-token")

    private class Source(val answer: BotAllowance?, val eligible: Boolean) : BotAllowanceSource {
        var asked = 0
        val winbackEvents = mutableListOf<String>()
        override suspend fun allowance() = answer
        override suspend fun confirm(productId: String, purchaseToken: String): PlanConfirmation = PlanConfirmation.Active(answer!!.copy(tier = "plan"))
        override fun track(name: String, step: String, props: Map<String, Any>) {}
        override suspend fun winbackEligible(): Boolean { asked++; return eligible }
        override fun trackWinback(event: String, props: Map<String, Any>) { winbackEvents += event }
    }

    private class Store(val terms: WinbackOffer.Terms?) : BotPlanPurchases {
        override val answers = MutableSharedFlow<StoreAnswer>(extraBufferCapacity = 4)
        var plainBuys = 0
        var trialBuys = 0
        override suspend fun price(productId: String) = "$14.99"
        override suspend fun buy(activity: Activity, productId: String) = true.also { plainBuys++ }
        override suspend fun owned(): StoreAnswer.Bought? = null
        override suspend fun winbackTerms(productId: String) = terms
        override suspend fun buyWinback(activity: Activity, productId: String) = true.also { trialBuys++ }
    }

    @Test fun anEligibleAccountAtTheLimitGetsTheTrialAndItsEventsAreLogged() = runTest {
        val source = Source(usedUp, eligible = true)
        val store = Store(terms)
        val vm = BotPlanViewModel(source, store)
        assertTrue(vm.refused())
        assertEquals(terms, vm.uiState.value.trial)
        vm.buy(Activity())
        assertEquals(1, store.trialBuys)
        assertEquals(0, store.plainBuys)
        store.answers.emit(StoreAnswer.Bought("monthly", "token-xxxxxxxxxxxxxxxxxxxx"))
        assertEquals(listOf("offer_shown", "offer_clicked", "offer_accepted"), source.winbackEvents)
    }

    @Test fun notEligibleOrNoOfferInGooglePlay_thePlainPlanAsBefore() = runTest {
        for ((eligible, t) in listOf(false to terms, true to null)) {
            val source = Source(usedUp, eligible)
            val store = Store(t)
            val vm = BotPlanViewModel(source, store)
            assertTrue(vm.refused())
            assertNull(vm.uiState.value.trial)
            vm.buy(Activity())
            assertEquals(1, store.plainBuys)
            assertEquals(0, store.trialBuys)
            assertTrue(source.winbackEvents.isEmpty())
        }
    }

    @Test fun neverAskedBeforeTheLimitAndOnlyOncePerScreen() = runTest {
        val notYet = Source(usedUp.copy(remainingMinutes = 30), eligible = true)
        BotPlanViewModel(notYet, Store(terms)).opened()
        assertEquals(0, notYet.asked)
        val atLimit = Source(usedUp, eligible = true)
        val vm = BotPlanViewModel(atLimit, Store(terms))
        vm.opened(); vm.refused(); vm.refused()
        assertEquals(1, atLimit.asked)
    }

    @Test fun dismissingIsLogged() = runTest {
        val source = Source(usedUp, eligible = true)
        val vm = BotPlanViewModel(source, Store(terms))
        vm.refused()
        vm.closeOffer()
        assertEquals(listOf("offer_shown", "offer_dismissed"), source.winbackEvents)
    }
}
