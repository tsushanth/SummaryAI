package com.kreativekoala.summaryai.ui.botplan

import android.app.Activity
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.PlanConfirmation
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

@OptIn(ExperimentalCoroutinesApi::class)
class BotPlanViewModelTest {
    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())
    @After fun tearDown() = Dispatchers.resetMain()

    private val usedUp = BotAllowance(
        enabled = true, tier = "free", limitMinutes = 120, remainingMinutes = 0,
        resetsAt = "2027-01-01T00:00:00.000Z", freeMinutes = 120, planMinutes = 480, productId = "monthly",
    )
    private val paid = usedUp.copy(tier = "plan", limitMinutes = 480, remainingMinutes = 360)

    private class Source(var answer: BotAllowance?) : BotAllowanceSource {
        var confirmation: PlanConfirmation = PlanConfirmation.NotConfirmed
        val confirmed = mutableListOf<String>()
        val steps = mutableListOf<String>()
        override suspend fun allowance() = answer
        override suspend fun confirm(productId: String, purchaseToken: String) = confirmation.also { confirmed += purchaseToken }
        override fun track(name: String, step: String, props: Map<String, Any>) { steps += step }
    }

    private class Store(val price: String? = "$14.99", var owned: StoreAnswer.Bought? = null, var opens: Boolean = true) : BotPlanPurchases {
        override val answers = MutableSharedFlow<StoreAnswer>(extraBufferCapacity = 4)
        override suspend fun price(productId: String) = price
        override suspend fun buy(activity: Activity, productId: String) = opens
        override suspend fun owned() = owned
    }

    @Test fun nothingIsShownWhileSwitchedOffOrWithMinutesLeftOrWithAnOldServer() = runTest {
        for (answer in listOf(null, BotAllowance(), usedUp.copy(remainingMinutes = 1), usedUp.copy(tier = "unlimited", remainingMinutes = null))) {
            val source = Source(answer)
            val vm = BotPlanViewModel(source, Store())
            vm.opened()
            assertFalse(vm.uiState.value.showUsedUp)
            assertFalse("the ordinary message must still be shown", vm.refused())
            assertFalse(vm.uiState.value.showOffer)
            assertTrue(source.steps.isEmpty())
        }
    }

    @Test fun openingTheScreenNeverPutsTheOfferInTheWay() = runTest {
        val source = Source(usedUp)
        val vm = BotPlanViewModel(source, Store())
        vm.opened(); vm.opened()
        assertTrue(vm.uiState.value.showUsedUp)
        assertFalse(vm.uiState.value.showOffer)
        assertEquals(listOf("limit_seen"), source.steps)
    }

    @Test fun aRefusedJoinShowsTheOfferWithGooglePlaysPrice() = runTest {
        val source = Source(usedUp)
        val vm = BotPlanViewModel(source, Store())
        assertTrue(vm.refused())
        assertTrue(vm.uiState.value.showOffer)
        assertEquals("$14.99", vm.uiState.value.price)
        assertEquals(listOf("limit_seen", "offer_shown"), source.steps)
    }

    @Test fun withoutAPriceThereIsNoOffer() = runTest {
        val vm = BotPlanViewModel(Source(usedUp), Store(price = null))
        assertFalse(vm.refused())
        assertFalse(vm.uiState.value.canOffer)
    }

    @Test fun aPayingPersonAtTheLimitIsToldButNotSoldAnything() = runTest {
        val vm = BotPlanViewModel(Source(paid.copy(remainingMinutes = 0)), Store())
        vm.opened()
        assertTrue(vm.uiState.value.showUsedUp)
        assertFalse(vm.uiState.value.canOffer)
        assertFalse(vm.refused())
    }

    @Test fun boughtCountsOnlyWhenTheServerConfirms() = runTest {
        val source = Source(usedUp)
        val store = Store()
        val vm = BotPlanViewModel(source, store)
        vm.refused()
        store.answers.emit(StoreAnswer.Bought("monthly", "tok"))
        assertEquals(BotPlanNotice.NOT_CONFIRMED, vm.uiState.value.notice)
        assertTrue("still free until confirmed", vm.uiState.value.allowance!!.isFree)
        assertTrue("confirm_failed" in source.steps)

        // The next visit finds the purchase and confirms it without another tap.
        source.confirmation = PlanConfirmation.Active(paid)
        store.owned = StoreAnswer.Bought("monthly", "tok")
        vm.opened()
        assertEquals(paid, vm.uiState.value.allowance)
        assertFalse(vm.uiState.value.showUsedUp)
    }

    @Test fun storeAnswers() = runTest {
        val cases = listOf(
            Triple(StoreAnswer.Pending, "store_pending", BotPlanNotice.PENDING),
            Triple(StoreAnswer.Cancelled, "store_cancelled", null),
            Triple(StoreAnswer.Failed(3), "store_error", BotPlanNotice.STORE_ERROR),
        )
        for ((answer, step, notice) in cases) {
            val source = Source(usedUp)
            val store = Store()
            val vm = BotPlanViewModel(source, store)
            vm.refused()
            vm.buy(Activity())
            store.answers.emit(answer)
            assertEquals(listOf("limit_seen", "offer_shown", "buy_tapped", step), source.steps)
            assertEquals(notice, vm.uiState.value.notice)
            assertFalse(vm.uiState.value.busy)
        }
    }

    @Test fun aPurchaseScreenThatDoesNotOpenIsSaid() = runTest {
        val source = Source(usedUp)
        val vm = BotPlanViewModel(source, Store(opens = false))
        vm.refused()
        vm.buy(Activity())
        assertEquals("store_unavailable", source.steps.last())
        assertEquals(BotPlanNotice.STORE_ERROR, vm.uiState.value.notice)
    }

    @Test fun theServersJsonIsRead() {
        val json = """{"enabled":true,"next_meeting_prompt":false,"tier":"free","used_minutes":120,"limit_minutes":120,"remaining_minutes":0,
            "resets_at":"2027-01-01T00:00:00.000Z","free_minutes":120,"plan_minutes":480,"product_id":"monthly"}"""
        assertEquals(usedUp, Gson().fromJson(json, BotAllowance::class.java))
        val off = Gson().fromJson("""{"enabled":false,"next_meeting_prompt":false}""", BotAllowance::class.java)
        assertFalse(off.enabled)
        assertFalse(off.usedUp)
        assertNull(off.remainingMinutes)
    }
}
