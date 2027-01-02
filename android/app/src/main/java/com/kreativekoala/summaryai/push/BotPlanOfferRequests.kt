package com.kreativekoala.summaryai.push

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * A tap on a bot-allowance notification (push/BotPushNotifications.kt) asks for the bot plan offer. MainActivity puts the
 * notification's kind here and opens the Join Meeting screen; its [BotPlanViewModel] takes it once and opens the offer.
 */
@Singleton
class BotPlanOfferRequests @Inject constructor() {
    private val _pending = MutableStateFlow<String?>(null)
    /** The kind of the notification that was tapped (refused | warn80), until the offer screen takes it. */
    val pending: StateFlow<String?> = _pending.asStateFlow()

    fun request(kind: String) {
        _pending.value = kind
    }

    /** The pending kind, consumed: a second call returns null. */
    fun take(): String? {
        while (true) {
            val kind = _pending.value ?: return null
            if (_pending.compareAndSet(kind, null)) return kind
        }
    }
}
