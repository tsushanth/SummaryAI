package com.kreativekoala.summaryai.data.repository

import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.api.BotAllowanceApi
import com.kreativekoala.summaryai.data.api.BotEventRequest
import com.kreativekoala.summaryai.data.api.BotPlanPurchaseRequest
import com.kreativekoala.summaryai.util.PhoneDevice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import retrofit2.HttpException
import javax.inject.Inject
import javax.inject.Singleton

/** What the server said about a purchase. */
sealed interface PlanConfirmation {
    data class Active(val allowance: BotAllowance) : PlanConfirmation
    /** The subscription was bought for another account. */
    data object OtherAccount : PlanConfirmation
    /** Not confirmed (yet): no network, Google did not answer, or it was refused. */
    data object NotConfirmed : PlanConfirmation
}

interface BotAllowanceSource {
    /** Null when the server cannot say; callers then show nothing. */
    suspend fun allowance(): BotAllowance?
    suspend fun confirm(productId: String, purchaseToken: String): PlanConfirmation
    /** Counts a step. Never fails and never waits. */
    fun track(name: String, step: String, props: Map<String, Any> = emptyMap())
}

@Singleton
class BotAllowanceRepository @Inject constructor(
    private val api: BotAllowanceApi,
    private val device: PhoneDevice,
) : BotAllowanceSource {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override suspend fun allowance(): BotAllowance? = runCatching { api.get() }.getOrNull()

    override suspend fun confirm(productId: String, purchaseToken: String): PlanConfirmation = try {
        PlanConfirmation.Active(api.confirmPurchase(BotPlanPurchaseRequest(purchaseToken, productId)))
    } catch (e: HttpException) {
        if (e.code() == 409) PlanConfirmation.OtherAccount else PlanConfirmation.NotConfirmed
    } catch (e: java.io.IOException) {
        PlanConfirmation.NotConfirmed
    }

    override fun track(name: String, step: String, props: Map<String, Any>) {
        // "test" keeps debug builds, emulators and Test Lab out of the counts.
        val all = if (device.isTest) props + ("test" to true) else props
        scope.launch { runCatching { api.event(BotEventRequest(name, step, all)) } }
    }
}
