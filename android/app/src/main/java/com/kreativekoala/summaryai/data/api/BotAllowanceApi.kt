package com.kreativekoala.summaryai.data.api

import com.google.gson.annotations.SerializedName
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST

/** Meeting-bot minutes, the bot plan and its step counts (docs/BOT_PLAN.md). An older server answers 404: nothing is shown. */
interface BotAllowanceApi {
    @GET("api/bot-allowance")
    suspend fun get(): BotAllowance

    @POST("api/bot-allowance/purchase")
    suspend fun confirmPurchase(@Body body: BotPlanPurchaseRequest): BotAllowance

    @POST("api/bot-allowance/events")
    suspend fun event(@Body body: BotEventRequest): Response<Unit>

    /** Whether this account may be shown the win-back offer. An older server answers 404: it is not shown. */
    @GET("api/offers/winback")
    suspend fun winback(): WinbackEligibility

    @POST("api/offers/winback/events")
    suspend fun winbackEvent(@Body body: WinbackEventRequest): Response<Unit>
}

data class WinbackEligibility(
    val eligible: Boolean = false,
    /** Google Play's tag of the offer to show. */
    val offerTag: String? = null,
)

data class WinbackEventRequest(val event: String, val props: Map<String, @JvmSuppressWildcards Any> = emptyMap())

/** The server's answer. With a switch off only the two booleans are there. */
data class BotAllowance(
    /** The bot plan may be offered to this account. */
    val enabled: Boolean = false,
    @SerializedName("next_meeting_prompt") val nextMeetingPrompt: Boolean = false,
    /** free | plan | unlimited */
    val tier: String? = null,
    @SerializedName("limit_minutes") val limitMinutes: Int? = null,
    /** Null when there is no limit. */
    @SerializedName("remaining_minutes") val remainingMinutes: Int? = null,
    @SerializedName("resets_at") val resetsAt: String? = null,
    @SerializedName("free_minutes") val freeMinutes: Int = 0,
    @SerializedName("plan_minutes") val planMinutes: Int = 0,
    @SerializedName("product_id") val productId: String? = null,
) {
    val isFree: Boolean get() = tier == "free"
    /** This month's bot time is used up. */
    val usedUp: Boolean get() = tier != null && remainingMinutes == 0
}

data class BotPlanPurchaseRequest(
    @SerializedName("purchase_token") val purchaseToken: String,
    @SerializedName("product_id") val productId: String,
)

data class BotEventRequest(val name: String, val step: String, val props: Map<String, @JvmSuppressWildcards Any>)
