package com.kreativekoala.summaryai.service.activation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FeatureEventsTest {
    private fun props(ok: Boolean, cancelled: Boolean, pending: Boolean) =
        FeatureEvents.purchaseProps(ok, cancelled, pending).toMap()

    @Test fun purchaseOk() = assertEquals(mapOf("step" to "ok"), props(true, false, false))

    @Test fun purchaseCancelledIsAFail() =
        assertEquals(mapOf("step" to "fail", "reason" to "cancelled"), props(false, true, false))

    @Test fun purchaseErrorIsAFail() =
        assertEquals(mapOf("step" to "fail", "reason" to "error"), props(false, false, false))

    @Test fun purchasePendingIsAFail() =
        assertEquals(mapOf("step" to "fail", "reason" to "pending"), props(true, false, true))

    @Test fun everyFeatureNameIsAllowedByTheServer() {
        val server = java.io.File("../../backend/src/services/activationEvents.ts").readText()
        for (name in FeatureEvents.ALL) assertTrue(name, server.contains("'$name'"))
    }

    @Test fun aPurchaseFailRowGoesOut() {
        val sent = ArrayList<String>()
        RecordSteps.install(RecordStepReporter(com.kreativekoala.summaryai.testutil.FakeSharedPreferences(), "1", false) { sent += it })
        try {
            FeatureEvents.track(FeatureEvents.PURCHASE_STEP, *FeatureEvents.purchaseProps(false, true, false))
        } finally { RecordSteps.install(null) }
        val json = com.google.gson.JsonParser.parseString(sent.single()).asJsonObject
        assertEquals("purchase_step", json["name"].asString)
        assertEquals("fail", json["props"].asJsonObject["step"].asString)
        assertEquals("cancelled", json["props"].asJsonObject["reason"].asString)
    }
}
