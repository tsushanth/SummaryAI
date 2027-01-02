package com.kreativekoala.summaryai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BotPlanPurchasesTest {
    private val ok = 0
    private val cancelled = 1
    private val purchased = 1
    private val pending = 2
    private fun bought(product: String, state: Int = purchased) = listOf(StorePurchase(listOf(product), state, "token"))

    @Test fun aPlanPurchaseIsReportedEvenWhenItsScreenIsLongClosed() {
        assertEquals(StoreAnswer.Bought("monthly", "token"), storeAnswerOf(ok, bought("monthly"), planScreenOpen = false))
        assertEquals(StoreAnswer.Pending, storeAnswerOf(ok, bought("monthly", pending), planScreenOpen = true))
    }

    @Test fun otherSubscriptionsAreNotThePlan() {
        for (other in listOf("mm_coach_unlimited_monthly", "mm_phone_number"))
            assertNull(storeAnswerOf(ok, bought(other), planScreenOpen = true))
    }

    @Test fun cancelAndErrorCountOnlyForThePlansOwnScreen() {
        assertEquals(StoreAnswer.Cancelled, storeAnswerOf(cancelled, emptyList(), planScreenOpen = true))
        assertEquals(StoreAnswer.Failed(3), storeAnswerOf(3, emptyList(), planScreenOpen = true))
        assertNull(storeAnswerOf(cancelled, emptyList(), planScreenOpen = false))
        assertNull(storeAnswerOf(3, emptyList(), planScreenOpen = false))
    }

    @Test fun thePriceShownIsThePlainMonthlyOneNotTheTrialAndNeverYearly() {
        val month = OfferPhase(14_990_000, "P1M", "$14.99", "USD")
        val trial = OfferCandidate("t1", "free-trial-3d", listOf(OfferPhase(0, "P3D"), month))
        val base = OfferCandidate("t2", null, listOf(month))
        val year = OfferCandidate("t3", null, listOf(OfferPhase(69_990_000, "P1Y", "$69.99", "USD")))
        val picked = monthlyBasePlan(listOf(trial, year, base))!!
        assertEquals("t2", picked.offer.offerToken)
        assertEquals("$14.99", picked.paidPhase.formattedPrice)
        assertNull(monthlyBasePlan(listOf(trial, year)))
    }
}
