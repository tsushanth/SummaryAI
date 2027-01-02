package com.kreativekoala.summaryai.service

import android.app.Activity
import com.kreativekoala.summaryai.service.activation.FeatureEvents
import com.kreativekoala.paywallkit.manager.PromoCodeManager
import android.content.Context
import android.util.Log
import com.android.billingclient.api.*
import com.kreativekoala.summaryai.data.local.SubscriptionStatus
import com.kreativekoala.summaryai.service.FacebookSDKHelper
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

data class BillingProduct(
    val productId: String,
    val title: String,
    val localizedPrice: String,
    val price: Double,
    val currencyCode: String,
    val period: Period,
    val trialDays: Int? = null,
    val productDetails: ProductDetails,
    val offerToken: String
) {
    enum class Period { WEEKLY, MONTHLY, YEARLY }
}

@Singleton
class BillingManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val subscriptionStatus: SubscriptionStatus
) : PurchasesUpdatedListener {

    companion object {
        private const val TAG = "BillingManager"
        const val COACHING_SUB_PRODUCT_ID = "mm_coach_unlimited_monthly"
        /**
         * Subscriptions for an own phone number start with this. They are confirmed (and acknowledged) by the server and
         * never unlock MM Pro. The server names the product; one without this prefix is not offered by the app.
         */
        const val PHONE_PRODUCT_PREFIX = "mm_phone_"
        // MM Pro subscription IDs only. Coaching is queried separately so a
        // misconfigured coaching IAP can never break the main paywall.
        private val PRODUCT_IDS = listOf(
            "meetingmindproweekly",
            "monthly",
            "yearly",
            "com.summaryai.subscription.weekly",
            "com.summaryai.subscription.monthly",
            "com.summaryai.subscription.yearly1",
        )
    }

    /** Coaching subscription product. Populated in a separate, fault-tolerant query. */
    private val _coachingProduct = MutableStateFlow<BillingProduct?>(null)
    val coachingProduct: StateFlow<BillingProduct?> = _coachingProduct

    /** Callback for coaching subscription purchases — owner posts the token to backend for verification + credit grant. */
    var onCoachingSubscriptionPurchased: ((productId: String, purchaseToken: String) -> Unit)? = null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _phonePurchases = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 4)
    /** (product, purchase token) of own-number subscriptions bought in the purchase screen. */
    val phonePurchases: SharedFlow<Pair<String, String>> = _phonePurchases

    private val _botPlanAnswers = MutableSharedFlow<StoreAnswer>(extraBufferCapacity = 4)
    /** How a purchase of the bot plan ended. The server, not this, decides whether the account has the plan. */
    val botPlanAnswers: SharedFlow<StoreAnswer> = _botPlanAnswers
    @Volatile private var botPlanScreenOpen = false

    private val _isSubscribed = MutableStateFlow(false)
    val isSubscribed: StateFlow<Boolean> = _isSubscribed

    private val _products = MutableStateFlow<List<BillingProduct>>(emptyList())
    val products: StateFlow<List<BillingProduct>> = _products

    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading

    private val billingClient = BillingClient.newBuilder(context)
        .setListener(this)
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
        )
        .build()

    fun initialize() {
        billingClient.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    Log.d(TAG, "Billing client connected")
                    scope.launch {
                        queryProducts()
                        // Coaching query is isolated: its failure (e.g. product still propagating
                        // in Play Console) must NOT block the main paywall from rendering.
                        runCatching { queryCoachingProduct() }
                            .onFailure { Log.w(TAG, "queryCoachingProduct failed (non-fatal): ${it.message}") }
                        queryExistingPurchases()
                    }
                } else {
                    Log.w(TAG, "Billing setup failed: ${result.debugMessage}")
                }
            }

            override fun onBillingServiceDisconnected() {
                Log.w(TAG, "Billing service disconnected — will retry on next call")
            }
        })
    }

    private suspend fun queryProducts() {
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                PRODUCT_IDS.map { id ->
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(id)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                }
            )
            .build()

        val result = billingClient.queryProductDetails(params)
        if (result.billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
            val billingProducts = result.productDetailsList?.mapNotNull { details ->
                val selected = selectOffer(details) ?: return@mapNotNull null
                val offerToken = selected.offer.offerToken
                val trialDays = selected.trialDays
                val paidPhase = selected.paidPhase
                val paidBillingPeriod = paidPhase.billingPeriod

                // Derive period from billing cycle of the paid phase
                val period = when {
                    paidBillingPeriod == "P1W" || paidBillingPeriod == "P7D"
                        || details.productId.contains("week", ignoreCase = true) -> BillingProduct.Period.WEEKLY
                    paidBillingPeriod == "P1M"
                        || details.productId == "monthly"
                        || details.productId.contains("month", ignoreCase = true) -> BillingProduct.Period.MONTHLY
                    else -> BillingProduct.Period.YEARLY
                }

                BillingProduct(
                    productId = details.productId,
                    title = details.title,
                    localizedPrice = paidPhase.formattedPrice,
                    price = paidPhase.priceAmountMicros / 1_000_000.0,
                    currencyCode = paidPhase.priceCurrencyCode,
                    period = period,
                    trialDays = trialDays,
                    productDetails = details,
                    offerToken = offerToken
                )
            }?.sortedBy { it.period.ordinal } ?: emptyList()

            _products.value = billingProducts
            Log.d(TAG, "Loaded ${billingProducts.size} products")
        } else {
            Log.w(TAG, "queryProductDetails failed: ${result.billingResult.debugMessage}")
        }
    }

    /**
     * Picks the offer Play should bill (longest free trial the user is eligible for, else the
     * base plan) via the pure [OfferSelector]. Play returns only offers the user is eligible for.
     */
    private fun selectOffer(details: ProductDetails): SelectedOffer? {
        val offers = details.subscriptionOfferDetails ?: return null
        return OfferSelector.select(offers.map(::offerCandidate))
    }

    /** Isolated coaching subscription query. Errors here must not affect _products. */
    private suspend fun queryCoachingProduct() {
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(COACHING_SUB_PRODUCT_ID)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                )
            )
            .build()
        val result = billingClient.queryProductDetails(params)
        if (result.billingResult.responseCode != BillingClient.BillingResponseCode.OK) {
            Log.w(TAG, "queryCoachingProduct: ${result.billingResult.debugMessage} (code=${result.billingResult.responseCode})")
            return
        }
        val details = result.productDetailsList?.firstOrNull() ?: run {
            Log.w(TAG, "queryCoachingProduct: product not available yet (Play Console may still be propagating)")
            return
        }
        val selected = selectOffer(details) ?: return
        val paidPhase = selected.paidPhase
        _coachingProduct.value = BillingProduct(
            productId = details.productId,
            title = details.title,
            localizedPrice = paidPhase.formattedPrice,
            price = paidPhase.priceAmountMicros / 1_000_000.0,
            currencyCode = paidPhase.priceCurrencyCode,
            period = BillingProduct.Period.MONTHLY,
            trialDays = null,
            productDetails = details,
            offerToken = selected.offer.offerToken,
        )
        Log.d(TAG, "Loaded coaching product: ${details.productId} @ ${paidPhase.formattedPrice}")
    }

    suspend fun queryExistingPurchases() {
        val result = billingClient.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build()
        )
        // Coaching subscription is separate from MM Pro — don't let it flip the Pro gate.
        val hasActive = result.purchasesList.any { purchase ->
            purchase.purchaseState == Purchase.PurchaseState.PURCHASED &&
                purchase.products.none { it == COACHING_SUB_PRODUCT_ID || isPhoneProduct(it) }
        }
        _isSubscribed.value = hasActive
        subscriptionStatus.setActive(hasActive)
        Log.d(TAG, "Existing purchases check — subscribed: $hasActive")

        // Acknowledge any unacknowledged purchases
        result.purchasesList.forEach { purchase ->
            if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED && !purchase.isAcknowledged &&
                purchase.products.none { isPhoneProduct(it) }
            ) {
                acknowledgePurchase(purchase)
            }
        }
    }

    /** Find the coaching subscription product if Play returned it during queryCoachingProduct. */
    fun findCoachingSubscription(): BillingProduct? = _coachingProduct.value

    /**
     * Launch Play's billing flow for the coaching subscription. Returns true if
     * the flow could be launched; false if the product isn't loaded (IAP not
     * created in Play Console yet, or queryProducts hasn't completed).
     */
    fun purchaseCoachingSubscription(activity: Activity): Boolean {
        val product = findCoachingSubscription() ?: run {
            Log.w(TAG, "Coaching subscription product not loaded; cannot launch flow.")
            return false
        }
        launchBillingFlow(activity, product)
        return true
    }

    private fun isPhoneProduct(productId: String) = productId.startsWith(PHONE_PRODUCT_PREFIX)

    /** The own-number subscription as Google Play offers it here, or null. Asked only when the server offers it. */
    suspend fun phoneProduct(productId: String): BillingProduct? {
        if (!isPhoneProduct(productId) || !billingClient.isReady) return null
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(productId)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                )
            )
            .build()
        val result = billingClient.queryProductDetails(params)
        if (result.billingResult.responseCode != BillingClient.BillingResponseCode.OK) return null
        val details = result.productDetailsList?.firstOrNull() ?: return null
        val selected = selectOffer(details) ?: return null
        val paid = selected.paidPhase
        return BillingProduct(
            productId = details.productId,
            title = details.title,
            localizedPrice = paid.formattedPrice,
            price = paid.priceAmountMicros / 1_000_000.0,
            currencyCode = paid.priceCurrencyCode,
            period = BillingProduct.Period.MONTHLY,
            productDetails = details,
            offerToken = selected.offer.offerToken,
        )
    }

    /** Opens the purchase screen; [accountHash] ties the purchase to the signed-in account. */
    fun launchPhonePurchase(activity: Activity, product: BillingProduct, accountHash: String): Boolean {
        val params = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(product.productDetails)
                        .setOfferToken(product.offerToken)
                        .build()
                )
            )
            .setObfuscatedAccountId(accountHash)
            .build()
        return billingClient.launchBillingFlow(activity, params).responseCode == BillingClient.BillingResponseCode.OK
    }

    /** The token of an own-number subscription this Google account already holds. */
    suspend fun phonePurchaseToken(productId: String): String? {
        if (!isPhoneProduct(productId) || !billingClient.isReady) return null
        val result = billingClient.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        )
        return result.purchasesList.firstOrNull {
            it.purchaseState == Purchase.PurchaseState.PURCHASED && productId in it.products
        }?.purchaseToken
    }

    private suspend fun botPlanDetails(productId: String): ProductDetails? {
        if (productId !in BotPlanProducts.ALL || !billingClient.isReady) return null
        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(
                listOf(
                    QueryProductDetailsParams.Product.newBuilder()
                        .setProductId(productId)
                        .setProductType(BillingClient.ProductType.SUBS)
                        .build()
                )
            )
            .build()
        val result = billingClient.queryProductDetails(params)
        if (result.billingResult.responseCode != BillingClient.BillingResponseCode.OK) return null
        return result.productDetailsList?.firstOrNull()
    }

    /** The bot plan at its plain monthly price, or null when Google Play does not offer it here. */
    suspend fun botPlanProduct(productId: String): BillingProduct? {
        val details = botPlanDetails(productId) ?: return null
        val selected = monthlyBasePlan(details.subscriptionOfferDetails.orEmpty().map(::offerCandidate)) ?: return null
        return BillingProduct(
            productId = details.productId,
            title = details.title,
            localizedPrice = selected.paidPhase.formattedPrice,
            price = selected.paidPhase.priceAmountMicros / 1_000_000.0,
            currencyCode = selected.paidPhase.priceCurrencyCode,
            period = BillingProduct.Period.MONTHLY,
            productDetails = details,
            offerToken = selected.offer.offerToken,
        )
    }

    /** The bot plan's win-back offer (found by its tag), or null when Google Play does not return it here. */
    suspend fun winbackTerms(productId: String): WinbackOffer.Terms? {
        val details = botPlanDetails(productId) ?: return null
        return WinbackOffer.pick(details.subscriptionOfferDetails.orEmpty().map(::offerCandidate))
    }

    /**
     * Opens Google Play's purchase screen for the win-back offer. The offer is chosen for this account by our server, so it is
     * marked personalized (EU consumer law: Google Play then says the price was personalized).
     */
    suspend fun launchWinbackPurchase(activity: Activity, productId: String, accountHash: String): Boolean {
        val details = botPlanDetails(productId) ?: return false
        val terms = WinbackOffer.pick(details.subscriptionOfferDetails.orEmpty().map(::offerCandidate)) ?: return false
        return kotlinx.coroutines.withContext(Dispatchers.Main) {
            botPlanScreenOpen = true
            val params = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(
                    listOf(
                        BillingFlowParams.ProductDetailsParams.newBuilder()
                            .setProductDetails(details)
                            .setOfferToken(terms.offerToken)
                            .build()
                    )
                )
                .setObfuscatedAccountId(accountHash)
                .setIsOfferPersonalized(true)
                .build()
            val opened = billingClient.launchBillingFlow(activity, params).responseCode == BillingClient.BillingResponseCode.OK
            if (!opened) botPlanScreenOpen = false
            opened
        }
    }

    /** Opens the purchase screen; [accountHash] ties the purchase to the signed-in account. */
    suspend fun launchBotPlanPurchase(activity: Activity, product: BillingProduct, accountHash: String): Boolean =
        kotlinx.coroutines.withContext(Dispatchers.Main) {
            botPlanScreenOpen = true
            launchPhonePurchase(activity, product, accountHash).also { opened -> if (!opened) botPlanScreenOpen = false }
        }

    /** A bot plan subscription this Google account already holds. */
    suspend fun ownedBotPlan(): StoreAnswer.Bought? {
        if (!billingClient.isReady) return null
        val result = billingClient.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()
        )
        return result.purchasesList.firstNotNullOfOrNull {
            storeAnswerOf(BillingClient.BillingResponseCode.OK, listOf(it.toStorePurchase()), false) as? StoreAnswer.Bought
        }
    }

    private fun Purchase.toStorePurchase() = StorePurchase(products, purchaseState, purchaseToken)

    private fun offerCandidate(o: ProductDetails.SubscriptionOfferDetails) = OfferCandidate(
        offerToken = o.offerToken,
        offerId = o.offerId,
        phases = o.pricingPhases.pricingPhaseList.map {
            OfferPhase(it.priceAmountMicros, it.billingPeriod, it.formattedPrice, it.priceCurrencyCode)
        },
        tags = o.offerTags,
    )

    fun launchBillingFlow(activity: Activity, product: BillingProduct) {
        val flowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(
                listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(product.productDetails)
                        .setOfferToken(product.offerToken)
                        .build()
                )
            )
            .build()

        _isLoading.value = true
        val result = billingClient.launchBillingFlow(activity, flowParams)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            _isLoading.value = false
            Log.w(TAG, "launchBillingFlow failed: ${result.debugMessage}")
        }
    }

    /**
     * Opens the Google Play promo code redemption flow.
     */
    fun redeemPromoCode(activity: Activity) {
        val params = InAppMessageParams.newBuilder()
            .addInAppMessageCategoryToShow(InAppMessageParams.InAppMessageCategoryId.TRANSACTIONAL)
            .build()
        // showInAppMessages handles subscription management; for promo code redemption
        // we open the Play Store redeem flow directly.
        billingClient.showInAppMessages(activity, params) { result ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                Log.d(TAG, "In-app message shown")
            }
        }
        // Also trigger the Play Store promo code redemption UI
        try {
            val intent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
                data = android.net.Uri.parse("https://play.google.com/redeem")
                setPackage("com.android.vending")
                addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.startActivity(intent)
        } catch (e: Exception) {
            Log.w(TAG, "Could not open Play Store redeem flow: ${e.message}")
        }
    }

    /**
     * Shows Google Play in-app messaging (subscription management, price change confirmations).
     * Call on Activity resume to re-engage lapsed subscribers.
     */
    fun showInAppMessages(activity: Activity) {
        val params = InAppMessageParams.newBuilder()
            .addInAppMessageCategoryToShow(InAppMessageParams.InAppMessageCategoryId.TRANSACTIONAL)
            .build()
        billingClient.showInAppMessages(activity, params) { result ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK
                && result.purchaseToken != null) {
                // A purchase was recovered — re-check subscription status
                Log.d(TAG, "In-app message recovered purchase, re-querying")
                scope.launch { queryExistingPurchases() }
            }
        }
    }

    fun restorePurchases() {
        _isLoading.value = true
        scope.launch {
            queryExistingPurchases()
            _isLoading.value = false
        }
    }

    private fun acknowledgePurchase(purchase: Purchase) {
        scope.launch {
            val params = AcknowledgePurchaseParams.newBuilder()
                .setPurchaseToken(purchase.purchaseToken)
                .build()
            val result = billingClient.acknowledgePurchase(params)
            Log.d(TAG, "Acknowledge result: ${result.responseCode}")
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: List<Purchase>?) {
        _isLoading.value = false
        storeAnswerOf(result.responseCode, purchases.orEmpty().map { it.toStorePurchase() }, botPlanScreenOpen)
            ?.let { _botPlanAnswers.tryEmit(it) }
        botPlanScreenOpen = false
        // purchase_step counts (no product, token or account): ok per purchase, fail with a fixed reason.
        if (result.responseCode == BillingClient.BillingResponseCode.OK) {
            purchases.orEmpty().forEach { p ->
                FeatureEvents.track(FeatureEvents.PURCHASE_STEP,
                    *FeatureEvents.purchaseProps(true, false, p.purchaseState == Purchase.PurchaseState.PENDING))
            }
        } else {
            FeatureEvents.track(FeatureEvents.PURCHASE_STEP,
                *FeatureEvents.purchaseProps(false, result.responseCode == BillingClient.BillingResponseCode.USER_CANCELED, false))
        }
        when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                purchases?.forEach { purchase ->
                    if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED) {
                        val productId = purchase.products.firstOrNull() ?: ""
                        // An own number: the server checks it with Google and acknowledges it. Not MM Pro.
                        if (isPhoneProduct(productId)) {
                            _phonePurchases.tryEmit(productId to purchase.purchaseToken)
                            return@forEach
                        }
                        // Coaching subscription has its own credit pipeline — do NOT mark
                        // the user as MM Pro. Fire callback to the owner so the token gets
                        // shipped to the backend for verification + credit grant.
                        if (productId == COACHING_SUB_PRODUCT_ID) {
                            if (!purchase.isAcknowledged) acknowledgePurchase(purchase)
                            onCoachingSubscriptionPurchased?.invoke(productId, purchase.purchaseToken)
                            Log.d(TAG, "Coaching subscription purchased: $productId")
                            return@forEach
                        }
                        _isSubscribed.value = true
                        subscriptionStatus.setActive(true)
                        PromoCodeManager.clearAfterConversion()
                        if (!purchase.isAcknowledged) acknowledgePurchase(purchase)
                        // Pull real price + currency from our loaded BillingProduct so
                        // Meta sees actual revenue values (was hardcoded 0/USD before).
                        val billingProduct = _products.value.firstOrNull { it.productId == productId }
                        val price = billingProduct?.price ?: 0.0
                        val currency = billingProduct?.currencyCode ?: "USD"
                        FacebookSDKHelper.logPurchase(price, currency, productId)
                        // Trial-start is a separate Meta event used for LTV cohorting.
                        // Dedupe inside the helper avoids re-firing on renewals.
                        if ((billingProduct?.trialDays ?: 0) > 0) {
                            FacebookSDKHelper.logTrialStartedOnce(productId)
                        }
                        // PaywallKit conversion telemetry — fires Supabase paywall_events row
                        // so we can reconcile against ASC/Play sales like VibeBuild Android does.
                        com.kreativekoala.paywallkit.manager.PaywallManager.trackEvent(
                            appId = "meetingmind",
                            placement = "play_billing_confirmed",
                            templateId = "default",
                            event = "purchased",
                            productId = productId,
                        )
                        Log.d(TAG, "Purchase successful: ${purchase.products} ($currency $price)")
                    }
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED ->
                Log.d(TAG, "Purchase cancelled by user")
            else -> {
                Log.w(TAG, "Purchase failed: ${result.debugMessage}")
                com.kreativekoala.summaryai.FailureReporter.failure(
                    flow = "play_billing_purchase",
                    message = "Play Billing purchase failed: code ${result.responseCode}",
                    context = mapOf("code" to result.responseCode.toString()),
                )
            }
        }
    }
}
