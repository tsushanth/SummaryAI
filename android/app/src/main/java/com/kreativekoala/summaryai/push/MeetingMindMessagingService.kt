package com.kreativekoala.summaryai.push

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.kreativekoala.summaryai.data.repository.BotAllowanceSource
import com.kreativekoala.summaryai.service.AuthService
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import javax.inject.Inject

/** Receives the server's pushes (data-only) and token rotations. */
@AndroidEntryPoint
class MeetingMindMessagingService : FirebaseMessagingService() {
    @Inject lateinit var registrar: PushTokenRegistrar
    @Inject lateinit var authService: AuthService
    @Inject lateinit var botEvents: BotAllowanceSource

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        // Signed out: the token is sent at the next sign-in (MainActivity).
        if (authService.authState.value.isAuthenticated) scope.launch { registrar.register(token) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        when (message.data["type"]) {
            BotPushNotifications.TYPE_WAITING_ROOM -> BotPushNotifications.showWaitingRoom(applicationContext, message.data)
            BotPushNotifications.TYPE_ALLOWANCE -> BotPushNotifications.showAllowance(applicationContext, message.data)?.let { kind ->
                botEvents.track("bot_plan_step", "push_shown", mapOf("kind" to kind))
            }
            SummaryPushNotifications.TYPE -> SummaryPushNotifications.show(applicationContext, message.data)
        }
    }
}
