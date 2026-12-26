package com.kreativekoala.summaryai.service.activation

/**
 * Feature use rows in `activation_events` (backend migration 054), sent through [RecordSteps] (anonymous id, test mark,
 * device tags). Names and counts only: never a query, question, caption or to-do text.
 *   todo_opened           the To-dos screen came to the front
 *   search_used           first search with text on a Search screen visit; props.results = count
 *   ask_all_used          a question sent to Ask all meetings; props.answered = true/false
 *   live_caption_started  Live caption started listening
 */
object FeatureEvents {
    const val TODO_OPENED = "todo_opened"
    const val SEARCH_USED = "search_used"
    const val ASK_ALL_USED = "ask_all_used"
    const val LIVE_CAPTION_STARTED = "live_caption_started"

    val ALL = listOf(TODO_OPENED, SEARCH_USED, ASK_ALL_USED, LIVE_CAPTION_STARTED)

    fun track(name: String, vararg props: Pair<String, Any>) = RecordSteps.track(name, *props)
}
