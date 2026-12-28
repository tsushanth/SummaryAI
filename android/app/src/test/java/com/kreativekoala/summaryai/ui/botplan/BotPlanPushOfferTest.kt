package com.kreativekoala.summaryai.ui.botplan

import android.app.Activity
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.PlanConfirmation
import com.kreativekoala.summaryai.push.BotPlanOfferRequests
import com.kreativekoala.summaryai.service.BotPlanPurchases
import com.kreativekoala.summaryai.service.StoreAnswer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The bot plan offer opened from a bot-allowance notification (MainActivity -> BotPlanOfferRequests -> Join Meeting). */
@OptIn(ExperimentalCoroutinesApi::class)
class BotPlanPushOfferTest {
    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())
    @After fun tearDown() = Dispatchers.resetMain()

    private val usedUp = BotAllowance(
        enabled = true, tier = "free", limitMinutes = 120, remainingMinutes = 0,
        resetsAt = "2027-01-01T00:00:00.000Z", freeMinutes = 120, planMinutes = 480, productId = "monthly",
    )
    private val at80 = usedUp.copy(remainingMinutes = 24)

    private class Source(var answer: BotAllowance?) : BotAllowanceSource {
        val steps = mutableListOf<Pair<String, Map<String, Any>>>()
        override suspend fun allowance() = answer
        override suspend fun confirm(productId: String, purchaseToken: String): PlanConfirmation = PlanConfirmation.NotConfirmed
        override fun track(name: String, step: String, props: Map<String, Any>) { steps += step to props }
    }

    private class Store(val price: String? = "$14.99") : BotPlanPurchases {
        override val answers = MutableSharedFlow<StoreAnswer>(extraBufferCapacity = 4)
        override suspend fun price(productId: String) = price
        override suspend fun buy(activity: Activity, productId: String) = true
        override suspend fun owned(): StoreAnswer.Bought? = null
    }

    private fun vm(source: Source, store: Store, kind: String?): Pair<BotPlanViewModel, BotPlanOfferRequests> {
        val requests = BotPlanOfferRequests()
        kind?.let(requests::request)
        return BotPlanViewModel(source, store, requests) to requests
    }

    @Test fun refusedOpensTheOfferAtTheLimit() = runTest {
        val source = Source(usedUp)
        val (vm, requests) = vm(source, Store(), "refused")
        assertTrue(vm.uiState.value.showOffer)
        assertEquals("$14.99", vm.uiState.value.price)
        assertEquals(mapOf<String, Any>("source" to "push_refused", "trial" to false), source.steps.first { it.first == "offer_shown" }.second)
        assertNull("taken once", requests.pending.value)
    }

    @Test fun refusedWithoutAProductBehavesAsTodayAtTheLimit() = runTest {
        val (vm, _) = vm(Source(usedUp), Store(price = null), "refused")
        assertFalse(vm.uiState.value.showOffer)
        assertTrue("the used-up line stays", vm.uiState.value.showUsedUp)
        assertFalse(vm.uiState.value.canOffer)
    }

    @Test fun refusedAfterTheMinutesCameBackOffersNothing() = runTest {
        val (vm, _) = vm(Source(at80), Store(), "refused")
        assertFalse(vm.uiState.value.showOffer)
    }

    @Test fun warn80OffersThePlanBeforeTheLimitToFreeAccounts() = runTest {
        val source = Source(at80)
        val (vm, _) = vm(source, Store(), "warn80")
        assertTrue(vm.uiState.value.showOffer)
        assertFalse("no used-up line", vm.uiState.value.showUsedUp)
        assertEquals("$14.99", vm.uiState.value.price)
        assertNull("the win-back offer stays at the limit only", vm.uiState.value.trial)
        assertEquals("push_warn80", source.steps.first { it.first == "offer_shown" }.second["source"])
        vm.buy(Activity())
        assertEquals("buy_tapped", source.steps.last().first)
    }

    @Test fun warn80WithoutAProductOrForAPayingAccountOffersNothing() = runTest {
        assertFalse(vm(Source(at80), Store(price = null), "warn80").first.uiState.value.showOffer)
        assertFalse(vm(Source(at80.copy(tier = "plan")), Store(), "warn80").first.uiState.value.showOffer)
        assertFalse(vm(Source(at80.copy(enabled = false)), Store(), "warn80").first.uiState.value.showOffer)
        assertFalse(vm(Source(null), Store(), "warn80").first.uiState.value.showOffer)
    }

    @Test fun aTapWhileTheScreenIsOpenAlsoOpensTheOffer() = runTest {
        val source = Source(usedUp)
        val (vm, requests) = vm(source, Store(), null)
        vm.opened()
        assertFalse(vm.uiState.value.showOffer)
        requests.request("refused")
        assertTrue(vm.uiState.value.showOffer)
        assertNull(requests.pending.value)
    }

    @Test fun withoutATapTheScreenIsUnchanged() = runTest {
        val (vm, _) = vm(Source(at80), Store(), null)
        vm.opened()
        assertFalse(vm.uiState.value.showOffer)
        assertNull("no price asked with minutes left", vm.uiState.value.price)
    }

    @Test fun requestsAreTakenOnce() {
        val requests = BotPlanOfferRequests()
        assertNull(requests.take())
        requests.request("warn80")
        assertEquals("warn80", requests.take())
        assertNull(requests.take())
    }
}
