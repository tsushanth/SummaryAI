package com.kreativekoala.summaryai.feedback

import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.PromptContext
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.TransportResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExitFeedbackTest {
    private class Capture : Transport {
        val sent = ArrayList<Map<String, Any?>>()
        override val enabled = true
        override fun send(payload: Payload): TransportResult { sent.add(payload.toWire()); return TransportResult.Success }
    }

    @Test fun configIsValid() {
        assertEquals(emptyList<String>(), ExitFeedback.config().errors)
        assertEquals("meetingmind", ExitFeedback.config().app)
        assertFalse(ExitFeedback.config().sendSigId)
        assertTrue(ExitFeedback.config().ctxKeys.isEmpty())
    }

    @Test fun deleteQuestionIsAskedOnceAndSendsNoId() {
        val t = Capture()
        val s = ExitFeedback.create(SignalStores.inMemory(), t)
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_DELETE, Origin.USER_ACTION, FormFamily.EXIT, PromptContext())
        assertTrue(r is PromptResult.Granted)
        val h = (r as PromptResult.Granted).handle
        h.answer(Answer(chips = listOf(ExitFeedback.LEAVING_REASONS.first().first)))
        s.flush()
        val answer = t.sent.single { it["type"] == "answer" }
        assertEquals("meetingmind", answer["app"])
        assertEquals("exit", answer["form"])
        assertEquals(ExitFeedback.TRIGGER_DELETE, answer["trigger"])
        assertNull(answer["sig_id"])
        val again = s.requestPrompt(ExitFeedback.TRIGGER_DELETE, Origin.USER_ACTION, FormFamily.EXIT, PromptContext())
        assertTrue(again is PromptResult.Denied)
    }

    @Test fun cancelQuestionDismissedIsNotAskedAgain() {
        val s = ExitFeedback.create(SignalStores.inMemory(), Capture())
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT, PromptContext())
        (r as PromptResult.Granted).handle.dismiss()
        assertTrue(s.requestPrompt(ExitFeedback.TRIGGER_CANCEL, Origin.USER_ACTION, FormFamily.EXIT, PromptContext()) is PromptResult.Denied)
    }

    @Test fun settingsRowAlwaysOpens() {
        val s = ExitFeedback.create(SignalStores.inMemory(), Capture())
        s.onSessionStart()
        val r = s.requestPrompt(ExitFeedback.TRIGGER_SETTINGS, Origin.USER_REQUESTED, FormFamily.EXIT, PromptContext())
        assertTrue(r is PromptResult.Granted)
    }

    @Test fun daysAwayAndVersionLabel() {
        val day = 24L * 60 * 60 * 1000
        assertNull(ExitFeedback.daysAway(0L, 100 * day))
        assertEquals(14L, ExitFeedback.daysAway(day, 15 * day))
        assertNull(ExitFeedback.daysAway(2 * day, day))
        assertEquals("1.0", ExitFeedback.versionLabel("1.0", false))
        assertEquals("1.0+debug", ExitFeedback.versionLabel("1.0", true))
    }
}
