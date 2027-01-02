package com.kreativekoala.summaryai.ui.settings

import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.AttendeeRecapRequest
import com.kreativekoala.summaryai.data.api.models.AttendeeRecapResponse
import com.kreativekoala.summaryai.data.repository.AttendeeRecapRepository
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy

class AttendeeRecapViewModelTest {
    private val gson = Gson()

    private fun vm(
        get: () -> AttendeeRecapResponse,
        put: (AttendeeRecapRequest) -> AttendeeRecapResponse = { error("unexpected PUT") },
    ): AttendeeRecapViewModel {
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, args ->
            when (m.name) {
                "getAttendeeRecap" -> get()
                "setAttendeeRecap" -> put(args!![0] as AttendeeRecapRequest)
                else -> error("unexpected call ${m.name}")
            }
        } as SummaryAIApi
        return AttendeeRecapViewModel(AttendeeRecapRepository(api))
    }

    private fun body(json: String) = gson.fromJson(json, AttendeeRecapResponse::class.java)

    @Test fun serverSwitchOff_staysHidden_andNeverSaves() = runBlocking {
        val v = vm(get = { body("""{"available":false,"enabled":false}""") })
        v.load()
        assertFalse(v.state.value.available)
        v.save(true) // would hit the "unexpected PUT" fake if it tried
        assertFalse(v.state.value.enabled)
    }

    @Test fun loadFails_staysHidden_noError() = runBlocking {
        val v = vm(get = { throw IOException("offline") })
        v.load()
        assertFalse(v.state.value.available)
        assertFalse(v.state.value.saveFailed)
    }

    @Test fun available_defaultOff_thenTurnOn_sendsTrue() = runBlocking {
        val sent = mutableListOf<Boolean>()
        val v = vm(
            get = { body("""{"available":true,"enabled":false}""") },
            put = { sent += it.enabled; body("""{"available":true,"enabled":true}""") },
        )
        v.load()
        assertTrue(v.state.value.available)
        assertFalse(v.state.value.enabled)
        v.save(true)
        assertEquals(listOf(true), sent)
        assertTrue(v.state.value.enabled)
        assertFalse(v.state.value.saving)
    }

    @Test fun saveFails_rollsBack_andShowsError() = runBlocking {
        val v = vm(
            get = { body("""{"available":true,"enabled":false}""") },
            put = { throw IOException("offline") },
        )
        v.load()
        v.save(true)
        assertFalse(v.state.value.enabled)
        assertTrue(v.state.value.saveFailed)
    }
}
