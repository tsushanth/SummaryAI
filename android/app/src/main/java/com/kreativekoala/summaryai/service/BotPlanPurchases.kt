package com.kreativekoala.summaryai.service

import android.app.Activity
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.Purchase
import com.kreativekoala.summaryai.data.local.TokenManager
import kotlinx.coroutines.flow.SharedFlow
import javax.inject.Inject

/** How Google Play's purchase screen ended. */
sealed interface StoreAnswer {
    data class Bought(val productId: String, val purchaseToken: String) : StoreAnswer
    /** The payment is still being processed. */
    data object Pending : StoreAnswer
    data object Cancelled : StoreAnswer
    /** [code] is Google Play's response code. */
    data class Failed(val code: Int) : StoreAnswer
}

/** Subscriptions that give the bot plan. Only the monthly one is offered; the others can still be held. */
object BotPlanProducts {
    const val MONTHLY = "monthly"
    val ALL = setOf(MONTHLY, "yearly", "meetingmindproweekly")
}

/**
 * What to tell the bot plan about a purchase update, or null when it is not about the plan. [planScreenOpen] is true when
 * the plan's purchase screen was opened last: a cancel or an error does not name a product.
 */
fun storeAnswerOf(code: Int, purchases: List<StorePurchase>, planScreenOpen: Boolean): StoreAnswer? {
    val plan = purchases.firstOrNull { p -> p.products.any { it in BotPlanProducts.ALL } }
    return when {
        code == BillingClient.BillingResponseCode.OK && plan != null -> when (plan.state) {
            Purchase.PurchaseState.PURCHASED ->
                StoreAnswer.Bought(plan.products.first { it in BotPlanProducts.ALL }, plan.token)
            Purchase.PurchaseState.PENDING -> StoreAnswer.Pending
            else -> null
        }
        !planScreenOpen || code == BillingClient.BillingResponseCode.OK -> null
        code == BillingClient.BillingResponseCode.USER_CANCELED -> StoreAnswer.Cancelled
        else -> StoreAnswer.Failed(code)
    }
}

/** The parts of a Play purchase [storeAnswerOf] looks at. */
data class StorePurchase(val products: List<String>, val state: Int, val token: String)

/** The monthly price without the free-trial offer: what the screen says is what the person pays from the first day. */
fun monthlyBasePlan(offers: List<OfferCandidate>): SelectedOffer? = offers
    .filter { it.offerId == null && it.phases.size == 1 }
    .firstOrNull { it.phases[0].billingPeriod == "P1M" && it.phases[0].priceAmountMicros > 0 }
    ?.let { SelectedOffer(it, trialDays = null, paidPhase = it.phases[0]) }

interface BotPlanPurchases {
    val answers: SharedFlow<StoreAnswer>
    /** The monthly price as Google Play shows it here, or null when the plan cannot be bought. */
    suspend fun price(productId: String): String?
    /** Opens Google Play's purchase screen. False when it could not be opened. */
    suspend fun buy(activity: Activity, productId: String): Boolean
    /** A plan this Google account already holds, so one the server has not seen can be confirmed. */
    suspend fun owned(): StoreAnswer.Bought?
    /** The win-back offer's free days and later price, or null when Google Play does not offer it here. */
    suspend fun winbackTerms(productId: String): WinbackOffer.Terms? = null
    /** Opens Google Play's purchase screen for the win-back offer. False when it could not be opened. */
    suspend fun buyWinback(activity: Activity, productId: String): Boolean = false
}

class PlayBotPlanPurchases @Inject constructor(
    private val billing: BillingManager,
    private val tokens: TokenManager,
) : BotPlanPurchases {
    override val answers: SharedFlow<StoreAnswer> get() = billing.botPlanAnswers

    override suspend fun price(productId: String): String? = billing.botPlanProduct(productId)?.localizedPrice

    override suspend fun buy(activity: Activity, productId: String): Boolean {
        val userId = tokens.userId ?: return false
        val product = billing.botPlanProduct(productId) ?: return false
        return billing.launchBotPlanPurchase(activity, product, accountHash(userId))
    }

    override suspend fun owned(): StoreAnswer.Bought? = billing.ownedBotPlan()

    override suspend fun winbackTerms(productId: String): WinbackOffer.Terms? = billing.winbackTerms(productId)

    override suspend fun buyWinback(activity: Activity, productId: String): Boolean {
        val userId = tokens.userId ?: return false
        return billing.launchWinbackPurchase(activity, productId, accountHash(userId))
    }
}
