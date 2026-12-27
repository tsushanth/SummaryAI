package com.kreativekoala.summaryai.service.activation

/**
 * Feature use rows in `activation_events` (backend migration 054), sent through [RecordSteps] (anonymous id, test mark,
 * device tags). Names and counts only: never a query, question, caption or to-do text.
 *   todo_opened           the To-dos screen came to the front
 *   search_used           first search with text on a Search screen visit; props.results = count
 *   ask_all_used          a question sent to Ask all meetings; props.answered = true/false
 *   live_caption_started  Live caption started listening
 *   live_caption_result   a Live caption session ended; props.got_text = true/false, props.error = fixed bucket
 *                         (LiveCaptionSession.ERROR_BUCKETS, "none" when fine)
 *   purchase_step         a Play purchase came back; props.step = ok | fail, props.reason = cancelled | error | pending
 */
object FeatureEvents {
    const val TODO_OPENED = "todo_opened"
    const val SEARCH_USED = "search_used"
    const val ASK_ALL_USED = "ask_all_used"
    const val LIVE_CAPTION_STARTED = "live_caption_started"
    const val LIVE_CAPTION_RESULT = "live_caption_result"
    const val PURCHASE_STEP = "purchase_step"

    val ALL = listOf(TODO_OPENED, SEARCH_USED, ASK_ALL_USED, LIVE_CAPTION_STARTED, LIVE_CAPTION_RESULT, PURCHASE_STEP)

    /** Play purchase result buckets (fixed set). */
    object PurchaseReason { const val CANCELLED = "cancelled"; const val ERROR = "error"; const val PENDING = "pending" }

    /** Props for one purchase_step row: ok, or fail with a fixed reason. */
    fun purchaseProps(responseOk: Boolean, cancelled: Boolean, pending: Boolean): Array<Pair<String, Any>> = when {
        responseOk && !pending -> arrayOf("step" to "ok")
        responseOk -> arrayOf("step" to "fail", "reason" to PurchaseReason.PENDING)
        cancelled -> arrayOf("step" to "fail", "reason" to PurchaseReason.CANCELLED)
        else -> arrayOf("step" to "fail", "reason" to PurchaseReason.ERROR)
    }

    fun track(name: String, vararg props: Pair<String, Any>) = RecordSteps.track(name, *props)
}
