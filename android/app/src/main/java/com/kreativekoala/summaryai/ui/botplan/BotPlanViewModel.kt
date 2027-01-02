package com.kreativekoala.summaryai.ui.botplan

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.data.repository.PlanConfirmation
import com.kreativekoala.summaryai.push.BotPlanOfferRequests
import com.kreativekoala.summaryai.push.BotPushNotifications
import com.kreativekoala.summaryai.service.BotPlanPurchases
import com.kreativekoala.summaryai.service.StoreAnswer
import com.kreativekoala.summaryai.service.WinbackOffer
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class BotPlanNotice { ACTIVE, PENDING, STORE_ERROR, NOT_CONFIRMED, OTHER_ACCOUNT }

data class BotPlanUiState(
    val allowance: BotAllowance? = null,
    /** Google Play's price. Without it the plan is not offered. */
    val price: String? = null,
    val showOffer: Boolean = false,
    /** Google Play's screen is open or the purchase is being confirmed. */
    val busy: Boolean = false,
    val notice: BotPlanNotice? = null,
    /**
     * The win-back offer (free days, then the monthly price), only when the server said this account is eligible and Google
     * Play returned the offer tagged winback14. Null: the plain plan is offered.
     */
    val trial: WinbackOffer.Terms? = null,
) {
    /** The line that this month's bot time is used up. */
    val showUsedUp: Boolean get() = allowance?.enabled == true && allowance.usedUp
    val canOffer: Boolean get() = showUsedUp && allowance?.isFree == true && price != null
}

/** The bot plan on the Join Meeting screen: offered when the free bot time is used up, and nowhere else. */
@HiltViewModel
class BotPlanViewModel @Inject constructor(
    private val source: BotAllowanceSource,
    private val purchases: BotPlanPurchases,
    private val requests: BotPlanOfferRequests = BotPlanOfferRequests(),
) : ViewModel() {
    private val _uiState = MutableStateFlow(BotPlanUiState())
    val uiState: StateFlow<BotPlanUiState> = _uiState.asStateFlow()

    private var limitSeen = false
    private var ownedTried = false
    private var winbackAsked = false

    init {
        viewModelScope.launch { purchases.answers.collect(::onStoreAnswer) }
        // A tap on a bot-allowance notification, before this screen opened or while it is open.
        viewModelScope.launch {
            requests.pending.filterNotNull().collect {
                val kind = requests.take() ?: return@collect
                launch { offerFromPush(kind) }
            }
        }
    }

    /**
     * Opened from a bot-allowance notification. At the limit this is the same offer as after a refused join; where the plan
     * cannot be bought the screen stays as it is today (the used-up line, no offer). The 80% warning also offers the plan
     * before the limit, to free accounts only, without the used-up line.
     */
    private suspend fun offerFromPush(kind: String) {
        load(priceWithMinutesLeft = kind == BotPushNotifications.KIND_WARN80)
        val state = _uiState.value
        val allowance = state.allowance ?: return
        val early = kind == BotPushNotifications.KIND_WARN80 && allowance.enabled && allowance.isFree && !allowance.usedUp && state.price != null
        if (state.canOffer || early) showOffer("push_$kind")
    }

    /** The Join Meeting screen came up. */
    fun opened() {
        viewModelScope.launch { load() }
    }

    /** A join was refused for lack of bot time. True when the offer is on screen, so the caller need not say it again. */
    suspend fun refused(): Boolean {
        load()
        if (!_uiState.value.canOffer) return false
        showOffer("refused")
        return true
    }

    fun openOffer() = showOffer("card")

    private fun showOffer(from: String) {
        _uiState.update { it.copy(showOffer = true) }
        track("offer_shown", "source" to from, "trial" to (_uiState.value.trial != null))
        if (_uiState.value.trial != null) source.trackWinback("offer_shown", mapOf("source" to from))
    }

    fun closeOffer() {
        if (_uiState.value.showOffer && _uiState.value.trial != null && !_uiState.value.busy) source.trackWinback("offer_dismissed")
        _uiState.update { it.copy(showOffer = false) }
    }

    fun clearNotice() = _uiState.update { it.copy(notice = null) }

    fun buy(activity: Activity) {
        val productId = _uiState.value.allowance?.productId ?: return
        if (_uiState.value.busy) return
        _uiState.update { it.copy(busy = true) }
        val trial = _uiState.value.trial
        track("buy_tapped", "trial" to (trial != null))
        if (trial != null) source.trackWinback("offer_clicked")
        viewModelScope.launch {
            val opened = if (trial != null) purchases.buyWinback(activity, productId) else purchases.buy(activity, productId)
            if (!opened) {
                if (trial != null) source.trackWinback("purchase_failed", mapOf("reason" to "store_unavailable"))
                track("store_unavailable")
                _uiState.update { it.copy(busy = false, showOffer = false, notice = BotPlanNotice.STORE_ERROR) }
            }
        }
    }

    private suspend fun load(priceWithMinutesLeft: Boolean = false) {
        val allowance = source.allowance()
        _uiState.update { it.copy(allowance = allowance) }
        if (allowance?.enabled != true || !allowance.isFree) return limitSeen(allowance)

        // A subscription the server does not know: bought before, or its confirmation got lost.
        if (!ownedTried) {
            ownedTried = true
            val owned = purchases.owned()
            val confirmed = owned?.let { source.confirm(it.productId, it.purchaseToken) }
            if (confirmed is PlanConfirmation.Active) {
                _uiState.update { it.copy(allowance = confirmed.allowance) }
                return limitSeen(confirmed.allowance)
            }
        }
        if (!allowance.usedUp && priceWithMinutesLeft) {
            _uiState.update { it.copy(price = allowance.productId?.let { id -> purchases.price(id) }) }
        }
        if (allowance.usedUp) {
            val productId = allowance.productId
            val price = productId?.let { purchases.price(it) }
            _uiState.update { it.copy(price = price) }
            // Asked once per screen, only at the limit, never before: no question or step before the card.
            if (productId != null && price != null && !winbackAsked) {
                winbackAsked = true
                val trial = if (source.winbackEligible()) purchases.winbackTerms(productId) else null
                _uiState.update { it.copy(trial = trial) }
            }
        }
        limitSeen(allowance)
    }

    private fun limitSeen(allowance: BotAllowance?) {
        if (limitSeen || allowance?.enabled != true || !allowance.usedUp) return
        limitSeen = true
        track("limit_seen", "tier" to allowance.tier.orEmpty(), "offer" to _uiState.value.canOffer)
    }

    private suspend fun onStoreAnswer(answer: StoreAnswer) {
        when (answer) {
            is StoreAnswer.Bought -> {
                if (_uiState.value.trial != null) source.trackWinback("offer_accepted", mapOf("product" to answer.productId))
                onBought(answer)
            }
            StoreAnswer.Pending -> finish(BotPlanNotice.PENDING, step = "store_pending")
            // The person changed their mind: nothing to say, the offer stays open.
            StoreAnswer.Cancelled -> {
                track("store_cancelled")
                _uiState.update { it.copy(busy = false) }
            }
            is StoreAnswer.Failed -> {
                if (_uiState.value.trial != null) source.trackWinback("purchase_failed", mapOf("code" to answer.code))
                finish(BotPlanNotice.STORE_ERROR, step = "store_error", "code" to answer.code)
            }
        }
    }

    private suspend fun onBought(answer: StoreAnswer.Bought) {
        when (val result = source.confirm(answer.productId, answer.purchaseToken)) {
            is PlanConfirmation.Active -> finish(BotPlanNotice.ACTIVE, result.allowance)
            PlanConfirmation.OtherAccount -> finish(BotPlanNotice.OTHER_ACCOUNT, step = "confirm_failed", "reason" to "other_account")
            PlanConfirmation.NotConfirmed -> {
                ownedTried = false // the next visit tries again
                finish(BotPlanNotice.NOT_CONFIRMED, step = "confirm_failed", "reason" to "not_confirmed")
            }
        }
    }

    private fun finish(notice: BotPlanNotice, step: String, vararg props: Pair<String, Any>) {
        track(step, *props)
        _uiState.update { it.copy(busy = false, showOffer = false, notice = notice) }
    }

    private fun finish(notice: BotPlanNotice, allowance: BotAllowance) =
        _uiState.update { it.copy(busy = false, showOffer = false, notice = notice, allowance = allowance) }

    private fun track(step: String, vararg props: Pair<String, Any>) = source.track("bot_plan_step", step, props.toMap())
}
