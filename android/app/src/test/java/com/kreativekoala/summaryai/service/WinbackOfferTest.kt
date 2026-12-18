package com.kreativekoala.summaryai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WinbackOfferTest {
    private val month = OfferPhase(14_990_000, "P1M", "$14.99", "USD")
    private val base = OfferCandidate("base", null, listOf(month))
    private val trial3 = OfferCandidate("t3", "free-trial-3d", listOf(OfferPhase(0, "P3D"), month))
    private val winback = OfferCandidate("wb", "winback14", listOf(OfferPhase(0, "P14D"), month), tags = listOf("winback14"))

    @Test fun theTagFitsGooglePlaysLimit() = assertEquals(true, WinbackOffer.TAG.length <= 20)

    @Test fun pickedByTagWhereverGooglePlayListsIt() {
        for (order in listOf(listOf(winback, base, trial3), listOf(base, trial3, winback), listOf(trial3, winback, base))) {
            assertEquals(WinbackOffer.Terms(14, "$14.99", "wb"), WinbackOffer.pick(order))
        }
    }

    @Test fun notByIdOrPosition() {
        val untagged = winback.copy(tags = emptyList())
        assertNull(WinbackOffer.pick(listOf(untagged, base)))
        assertNull(WinbackOffer.pick(listOf(base, trial3)))
    }

    @Test fun onlyAFreePhaseThenTheMonthlyPrice() {
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(OfferPhase(0, "P14D"))))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(OfferPhase(1_000_000, "P14D"), month)))))
        assertNull(WinbackOffer.pick(listOf(winback.copy(phases = listOf(OfferPhase(0, "P14D"), OfferPhase(69_990_000, "P1Y", "$69.99"))))))
    }

    @Test fun theOrdinaryPaywallNeverPicksTheWinbackOffer() {
        // It has the longest free trial, so without the exclusion the selector would choose it for everyone.
        assertEquals("t3", OfferSelector.select(listOf(winback, trial3, base))!!.offer.offerToken)
        assertEquals("base", OfferSelector.select(listOf(winback, base))!!.offer.offerToken)
        assertNull(OfferSelector.select(listOf(winback)))
    }

    @Test fun theBotPlanPriceIgnoresIt() {
        assertEquals("base", monthlyBasePlan(listOf(winback, base))!!.offer.offerToken)
    }
}
