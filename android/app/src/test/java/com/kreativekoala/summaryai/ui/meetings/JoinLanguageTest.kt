package com.kreativekoala.summaryai.ui.meetings

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.LanguageCatalog
import com.kreativekoala.summaryai.data.MeetingLanguages
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.api.models.DefaultLanguageRequest
import com.kreativekoala.summaryai.data.local.PreferencesManager
import com.kreativekoala.summaryai.data.repository.TranscriptionLanguagesRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import retrofit2.Response
import java.io.File
import java.lang.reflect.Proxy

/** The Join Meeting screen's language wiring that does not need Android: what a pick stores and what opening writes. */
class JoinLanguageTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @After fun tearDown() = scope.cancel()

    private fun prefs() = PreferencesManager(PreferenceDataStoreFactory.create(scope = scope) { File(tmp.root, "p.preferences_pb") })

    private fun catalog(serverDefault: String = "auto", fromServer: Boolean = true) = LanguageCatalog(
        languages = listOf("en", "es", "ru").map { MeetingLanguages.Option(it, it) },
        defaultLanguage = serverDefault,
        fromServer = fromServer,
    )

    // ---- a pick (a tap on the suggestion is the same call) ----

    @Test fun aPickIsRememberedLocallyAndSavedAsTheBackendDefault() = runBlocking {
        val saved = ArrayList<String>()
        val api = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, args ->
            if (m.name == "setDefaultTranscriptionLanguage") {
                saved += (args!![0] as DefaultLanguageRequest).language
                Response.success("{}".toResponseBody("application/json".toMediaType()))
            } else Gson().fromJson("{}", Any::class.java)
        } as SummaryAIApi
        val p = prefs()
        persistLanguagePick("ru", p, TranscriptionLanguagesRepository(api, p))
        assertEquals("ru", p.meetingLanguage.first())
        assertEquals(listOf("ru"), saved)
    }

    // ---- opening the screen ----

    @Test fun openingWithNothingSavedWritesNothing() {
        // New install: local copy reads "auto" (nothing stored), backend default auto.
        val sync = syncServerDefault(catalog(), localCopy = "auto")!!
        assertEquals("auto", sync.language)
        assertEquals(false, sync.writeLocalCopy)
    }

    @Test fun aBackendDefaultIsShownAndCachedOnlyWhenItDiffers() {
        assertEquals(ServerDefaultSync("es", true), syncServerDefault(catalog("es"), localCopy = "auto"))
        assertEquals(ServerDefaultSync("es", false), syncServerDefault(catalog("es"), localCopy = "es"))
        // The backend cleared its default: the stale local language is replaced, as before.
        assertEquals(ServerDefaultSync("auto", true), syncServerDefault(catalog("auto"), localCopy = "ru"))
        // A backend value outside the list is treated as Auto.
        assertEquals(ServerDefaultSync("auto", false), syncServerDefault(catalog("xx"), localCopy = "auto"))
    }

    @Test fun theFallbackListChangesNothing() {
        assertNull(syncServerDefault(catalog(fromServer = false), localCopy = "auto"))
    }

    @Test fun nothingIsStoredByOpeningTheScreen() = runBlocking {
        val p = prefs()
        val sync = syncServerDefault(catalog(), localCopy = p.meetingLanguage.first())!!
        if (sync.writeLocalCopy) p.setMeetingLanguage(sync.language)
        // Still never written: a later older-or-newer build sees an untouched picker.
        assertEquals("auto", p.meetingLanguage.first())
        assertEquals(false, sync.writeLocalCopy)
    }
}
