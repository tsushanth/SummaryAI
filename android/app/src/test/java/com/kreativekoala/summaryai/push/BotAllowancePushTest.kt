package com.kreativekoala.summaryai.push

import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.push.BotPushNotifications.AllowancePush
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BotAllowancePushTest {
    private fun msg(vararg pairs: Pair<String, String>) = mapOf("type" to "bot_allowance") + pairs

    @Test fun typeAndKindsMatchTheServer() {
        // backend/src/services/pushNotifications.ts: type bot_allowance, kind refused | warn80
        assertEquals("bot_allowance", BotPushNotifications.TYPE_ALLOWANCE)
        assertEquals("refused", BotPushNotifications.KIND_REFUSED)
        assertEquals("warn80", BotPushNotifications.KIND_WARN80)
    }

    @Test fun refusedNeedsTheMeetingName() {
        assertEquals(
            AllowancePush.Refused("Weekly sync", "2026-12"),
            BotPushNotifications.parseAllowance(msg("kind" to "refused", "meeting_label" to " Weekly sync ", "month" to "2026-12"))
        )
        // No name: no wording for it, so nothing is shown.
        assertNull(BotPushNotifications.parseAllowance(msg("kind" to "refused", "month" to "2026-12")))
        assertNull(BotPushNotifications.parseAllowance(msg("kind" to "refused", "meeting_label" to "  ", "month" to "2026-12")))
    }

    @Test fun warn80ReadsWholeMinutes() {
        assertEquals(
            AllowancePush.Warn80(96, 120, "2026-12"),
            BotPushNotifications.parseAllowance(msg("kind" to "warn80", "used_minutes" to "96", "limit_minutes" to "120", "month" to "2026-12"))
        )
        for ((used, limit) in listOf("96.5" to "120", "x" to "120", "96" to "0", "-1" to "120", "96" to "")) {
            assertNull("$used/$limit", BotPushNotifications.parseAllowance(msg("kind" to "warn80", "used_minutes" to used, "limit_minutes" to limit)))
        }
        assertNull(BotPushNotifications.parseAllowance(msg("kind" to "warn80", "limit_minutes" to "120")))
    }

    @Test fun otherMessagesAreNotAllowancePushes() {
        assertNull(BotPushNotifications.parseAllowance(msg("kind" to "warn90", "used_minutes" to "1", "limit_minutes" to "2")))
        assertNull(BotPushNotifications.parseAllowance(msg()))
        assertNull(BotPushNotifications.parseAllowance(mapOf("type" to "bot_waiting_room", "kind" to "refused", "meeting_label" to "A")))
    }

    @Test fun oneNotificationPerKindPerMonth() {
        val dec = BotPushNotifications.allowanceNotificationId(AllowancePush.Refused("A", "2026-12"))
        assertEquals(dec, BotPushNotifications.allowanceNotificationId(AllowancePush.Refused("B", "2026-12")))
        assertNotEquals(dec, BotPushNotifications.allowanceNotificationId(AllowancePush.Refused("A", "2027-01")))
        assertNotEquals(dec, BotPushNotifications.allowanceNotificationId(AllowancePush.Warn80(96, 120, "2026-12")))
        assertEquals(
            BotPushNotifications.allowanceNotificationId(AllowancePush.Warn80(96, 120, "2026-12")),
            BotPushNotifications.allowanceNotificationId(AllowancePush.Warn80(100, 120, "2026-12"))
        )
    }

    @Test fun bodiesUseTheApprovedStringsWithTheirArguments() {
        val (refusedRes, refusedArgs) = BotPushNotifications.allowanceBodyRes(AllowancePush.Refused("Weekly sync", "2026-12"))
        assertEquals(R.string.bot_allowance_refused_body, refusedRes)
        assertArrayEquals(arrayOf<Any>("Weekly sync"), refusedArgs)
        val (warnRes, warnArgs) = BotPushNotifications.allowanceBodyRes(AllowancePush.Warn80(96, 120, "2026-12"))
        assertEquals(R.string.bot_allowance_warn80_body, warnRes)
        assertArrayEquals(arrayOf<Any>(96, 120), warnArgs)
    }

    @Test fun englishWordingIsTheOwnersAndFormats() {
        val xml = java.io.File("src/main/res/values/strings_bot_push.xml").readText()
        fun string(name: String) = Regex("<string name=\"$name\">(.*?)</string>").find(xml)!!.groupValues[1].replace("\\'", "'")
        assertEquals(
            "You've used this month's meeting bot minutes, so the bot did not join Weekly sync. Upgrade for more bot time.",
            String.format(string("bot_allowance_refused_body"), "Weekly sync")
        )
        assertEquals(
            "You've used 80% of this month's meeting bot minutes (96 of 120). Upgrade for more bot time.",
            String.format(string("bot_allowance_warn80_body"), 96, 120)
        )
        assertEquals("Upgrade", string("bot_allowance_upgrade"))
    }
}
