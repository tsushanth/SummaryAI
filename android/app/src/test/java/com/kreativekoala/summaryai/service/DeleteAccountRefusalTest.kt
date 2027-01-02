package com.kreativekoala.summaryai.service

import com.kreativekoala.summaryai.util.ApiErrors
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class DeleteAccountRefusalTest {
    private fun refused(status: Int, body: String) =
        Response.error<Unit>(status, body.toResponseBody("application/json".toMediaType()))

    @Test fun `a refusal is a failure and keeps the server's explanation`() {
        val r = refused(409, """{"error":{"code":"STRIPE_SUBSCRIPTION_ACTIVE","message":"Cancel it first."}}""")
        val e = assertThrows(HttpException::class.java) { r.throwIfRefused() }
        assertEquals("Cancel it first.", ApiErrors.parse(e).message)
    }

    @Test fun `a server error is a failure too`() {
        assertThrows(HttpException::class.java) { refused(503, "").throwIfRefused() }
    }

    @Test fun `success and accepted pass`() {
        Response.success(Unit).throwIfRefused()
        Response.success(202, Unit).throwIfRefused()
    }
}
