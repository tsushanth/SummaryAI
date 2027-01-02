package com.kreativekoala.summaryai.service

/**
 * The win-back offer: Google Play's developer-determined offer tagged [TAG] on the bot plan (14 days free, then the normal
 * monthly price). Google Play shows it to everyone who asks, so the app offers it only when the server says this account is
 * eligible (GET /api/offers/winback), and finds it by its tag, never by its place in Google Play's list.
 */
object WinbackOffer {
    const val TAG = "winback14"

    fun isWinback(offer: OfferCandidate): Boolean = TAG in offer.tags

    /** What the card says: the free days and the price charged after them. */
    data class Terms(val trialDays: Int, val price: String, val offerToken: String)

    /**
     * The offer tagged [TAG] whose phases are exactly: one free phase, then a paid monthly phase. Null when Google Play did
     * not return such an offer here (then the plain plan is offered as before).
     */
    fun pick(offers: List<OfferCandidate>): Terms? {
        val offer = offers.firstOrNull { isWinback(it) } ?: return null
        val free = offer.phases.firstOrNull() ?: return null
        val paid = offer.phases.getOrNull(1) ?: return null
        if (offer.phases.size != 2 || free.priceAmountMicros != 0L || paid.priceAmountMicros <= 0L || paid.billingPeriod != "P1M") return null
        val days = OfferSelector.periodToDays(free.billingPeriod) ?: return null
        return Terms(days, paid.formattedPrice, offer.offerToken)
    }
}
