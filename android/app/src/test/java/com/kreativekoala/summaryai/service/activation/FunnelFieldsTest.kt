package com.kreativekoala.summaryai.service.activation

import com.google.gson.JsonParser
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File

private class Sink : ActivationSink {
    data class Event(val name: String, val params: Map<String, Any>)
    val events = mutableListOf<Event>()
    val props = linkedMapOf<String, String>()
    override fun log(name: String, params: Map<String, Any>) { events += Event(name, params) }
    override fun setUserProperty(name: String, value: String) { props[name] = value }
}

private class Fetcher(private val raw: String?) : ReferrerFetcher {
    override fun fetch(onResult: (String?) -> Unit) = onResult(raw)
}

class FunnelFieldsTest {
    // The tests run with the module directory (android/app) as the working directory, like RecordStepsTest.
    private val fixture = JsonParser.parseString(File("../../backend/test/fixtures/install-referrer-labels.json").readText()).asJsonObject

    private lateinit var prefs: FakeSharedPreferences
    private lateinit var sink: Sink
    private val posted = mutableListOf<Pair<String, Map<String, Any>>>()
    private var uiTag: String? = "ru-RU"
    private fun hook() = FunnelHook({ uiTag }) { n, p -> posted += n to p }
    private fun tracker(on: Boolean) = ActivationTracker(prefs, sink, if (on) hook() else null) { 1_000_000_000_000L }

    @Before fun setUp() { prefs = FakeSharedPreferences(); sink = Sink(); posted.clear() }

    // ---- the shared label cases ---------------------------------------------------------------

    @Test fun labelSetAndCampaignTagsEqualTheSharedFixture() {
        assertEquals(fixture["labels"].asJsonArray.map { it.asString }.toSet(), InstallLabels.LABELS)
        assertEquals(fixture["campaign_tags"].asJsonArray.map { it.asString }.toSet(), InstallLabels.CAMPAIGN_TAGS)
    }

    @Test fun everyFixtureCaseGetsItsLabelAndCampaign() {
        val cases = fixture["cases"].asJsonArray
        assertTrue(cases.size() >= 30)
        for (c in cases) {
            val o = c.asJsonObject
            val raw = if (o["referrer"].isJsonNull) null else o["referrer"].asString
            val got = InstallLabels.parse(raw)
            assertEquals(o["name"].asString, o["label"].asString, got.label)
            assertEquals(o["name"].asString + " (campaign)", o["camp"].asString, got.camp)
        }
    }

    @Test fun everyLabelHasAtLeastOneCaseAndTheExperimentTagIsCovered() {
        val cases = fixture["cases"].asJsonArray.map { it.asJsonObject }
        for (l in InstallLabels.LABELS) assertTrue(l, cases.any { it["label"].asString == l })
        for (t in InstallLabels.CAMPAIGN_TAGS) assertTrue(t, cases.any { it["camp"].asString == t })
    }

    @Test fun neverThrowsOnJunk() {
        for (raw in listOf("\u0000", "=", "&&&", "%", "%zz=%zz", "a".repeat(5000), "utm_medium=cpc&" + "b=".repeat(3000))) {
            assertTrue(InstallLabels.labelOf(raw) in InstallLabels.LABELS)
        }
    }

    // ---- languages ----------------------------------------------------------------------------

    @Test fun uiLanguagesAreTheAppLocaleBaseTags() {
        val xml = File("src/main/res/xml/locales_config.xml").readText()
        val tags = Regex("""<locale android:name="([^"]+)"""").findAll(xml).map { it.groupValues[1].substringBefore('-').lowercase() }.toSet()
        assertEquals(tags, FunnelLanguages.UI_LANGUAGES)
    }

    @Test fun uiLanguageFoldsRegionsAndUnknownIsOther() {
        assertEquals("zh", FunnelLanguages.ui("zh-TW"))
        assertEquals("pt", FunnelLanguages.ui("pt_BR"))
        assertEquals("id", FunnelLanguages.ui("in"))
        assertEquals("ru", FunnelLanguages.ui("RU"))
        assertEquals("other", FunnelLanguages.ui("xx"))
        assertEquals("other", FunnelLanguages.ui(null))
        assertEquals("other", FunnelLanguages.ui(""))
    }

    @Test fun transcriptionChoiceIsAutoOrABaseTag() {
        assertEquals("auto", FunnelLanguages.rec("auto"))
        assertEquals("auto", FunnelLanguages.rec(null))
        assertEquals("auto", FunnelLanguages.rec("junk!"))
        assertEquals("ru", FunnelLanguages.rec("RU-ru"))
        assertEquals("id", FunnelLanguages.rec("in"))
    }

    // ---- funnel off: exactly the old behaviour -------------------------------------------------

    @Test fun flagOffFirstOpenAndSignupAreExactlyWhatTheyWere() {
        val t = tracker(on = false)
        t.onAppStart("fresh", Fetcher("gclid=abc123&utm_medium=cpc&utm_campaign=exp100_m"))
        t.signupDone("google")
        assertEquals(listOf(ActivationEvents.FIRST_OPEN, ActivationEvents.SIGNUP_DONE), sink.events.map { it.name })
        assertEquals(
            mapOf("install_kind" to "fresh", "utm_source" to "none", "utm_medium" to "cpc", "utm_campaign" to "exp100_m"),
            sink.events[0].params,
        )
        assertEquals(mapOf("install_source" to "none", "install_medium" to "cpc", "install_campaign" to "exp100_m", "install_kind" to "fresh"), sink.props)
        assertEquals(mapOf("method" to "google"), sink.events[1].params)
        assertTrue(posted.isEmpty())
        assertNull(t.accountLinkBody("anon-1234567890abcd"))
        assertFalse(prefs.all.keys.any { it.startsWith("funnel_") })
    }

    @Test fun flagOffRecordStepsCarryNoLanguage() {
        val sent = ArrayList<String>()
        val r = RecordStepReporter(prefs, "1.7.20", testDevice = false, post = { sent += it })
        r.send("record_clicked", mapOf("step" to "tap"))
        val props = JsonParser.parseString(sent.single()).asJsonObject["props"].asJsonObject
        assertEquals(setOf("step", "test"), props.keySet())
    }

    // ---- funnel on -----------------------------------------------------------------------------

    @Test fun firstLaunchOfAFreshAdInstallSendsLabelTagAndLanguageOnce() {
        val t = tracker(on = true)
        val fetcher = Fetcher("gclid=abc123&utm_medium=cpc&utm_campaign=EXP100_M&utm_content=secret-code")
        t.onAppStart("fresh", fetcher)
        t.onAppStart("fresh", fetcher)
        assertEquals(1, posted.size)
        assertEquals("landed", posted[0].first)
        assertEquals(mapOf<String, Any>("kind" to "fresh", "ui_lang" to "ru", "ref" to "ads", "camp" to "exp100_m"), posted[0].second)
        assertEquals("ads", sink.props["install_label"])
        assertEquals("exp100_m", sink.props["install_camp"])
        val fo = sink.events.single { it.name == ActivationEvents.FIRST_OPEN }.params
        assertEquals("ads", fo["install_label"]); assertEquals("ru", fo["ui_lang"])
    }

    @Test fun anUpdateInstallGetsNoLabel() {
        val t = tracker(on = true)
        t.onAppStart("update", Fetcher("utm_medium=cpc"))
        assertEquals(mapOf<String, Any>("kind" to "update", "ui_lang" to "ru"), posted.single().second)
        assertFalse(sink.props.containsKey("install_label"))
        assertNull(t.accountLinkBody("anon-1234567890abcd"))
    }

    @Test fun nothingRawLeavesThePhoneInTheFunnelFields() {
        val t = tracker(on = true)
        t.onAppStart("fresh", Fetcher("gclid=abc123SECRET&utm_medium=cpc&utm_campaign=exp100_m&utm_content=codeXYZ"))
        t.signupDone("email")
        val everything = posted.toString() + t.accountLinkBody("anon-1234567890abcd") + sink.props.filterKeys { it in setOf("install_label", "install_camp") } +
            sink.events.single { it.name == ActivationEvents.FIRST_OPEN }.params.filterKeys { it in setOf("install_label", "install_camp", "ui_lang") }
        assertFalse(everything.contains("abc123"))
        assertFalse(everything.contains("codeXYZ"))
    }

    @Test fun signupIsPostedOnceWithMethodAndLanguage() {
        val t = tracker(on = true)
        t.onAppStart("fresh", Fetcher(null))
        t.signupDone("google"); t.signupDone("email")
        val s = posted.filter { it.first == "signup_done" }
        assertEquals(1, s.size)
        assertEquals(mapOf<String, Any>("method" to "google", "ui_lang" to "ru"), s[0].second)
    }

    @Test fun accountLinkBodyHasOnlyTheLabelTagAndTheInstallId() {
        val t = tracker(on = true)
        assertNull(t.accountLinkBody("anon-1234567890abcd")) // before first launch is recorded
        t.onAppStart("fresh", Fetcher("utm_medium=cpc&utm_campaign=exp100_m"))
        val body = t.accountLinkBody("anon-1234567890abcd")!!
        assertEquals(
            mapOf<String, Any>("anon_id" to "anon-1234567890abcd", "platform" to "android", "utm_source" to "ads", "utm_medium" to "play_referrer", "utm_campaign" to "exp100_m"),
            body,
        )
        t.markLinked()
        assertNull(t.accountLinkBody("anon-1234567890abcd"))
    }

    @Test fun aBuildWithTheFlagOffNeverSendsALinkEvenIfAnEarlierBuildStoredALabel() {
        tracker(on = true).onAppStart("fresh", Fetcher("utm_medium=cpc"))
        val off = tracker(on = false)
        assertNull(off.accountLinkBody("anon-1234567890abcd"))
    }

    @Test fun noCampaignTagMeansNoCampaignKey() {
        val t = tracker(on = true)
        t.onAppStart("fresh", Fetcher("utm_source=google-play&utm_medium=organic"))
        val body = t.accountLinkBody("anon-1234567890abcd")!!
        assertEquals("organic", body["utm_source"])
        assertFalse(body.containsKey("utm_campaign"))
    }

    @Test fun recordStepsCarryTheLanguageWhenAsked() {
        val sent = ArrayList<String>()
        val r = RecordStepReporter(prefs, "1.7.20", false, common = { mapOf("ui_lang" to "ru") }, post = { sent += it })
        r.send("record_clicked", mapOf("step" to "join_meeting", "rec_lang" to "ru"))
        val props = JsonParser.parseString(sent.single()).asJsonObject["props"].asJsonObject
        assertEquals("ru", props["ui_lang"].asString)
        assertEquals("ru", props["rec_lang"].asString)
        assertTrue(props.size() <= 8)
    }

    /** 'landed' is sent once, from the referrer callback; RecordSteps drops it if nothing is installed yet. */
    @Test fun theStepReporterIsInstalledBeforeTheFirstOpenCapture() {
        val src = File("src/main/java/com/kreativekoala/summaryai/service/activation/ActivationPlumbing.kt").readText()
        val install = src.indexOf("RecordSteps.install(")
        val start = src.indexOf("tracker.onAppStart(")
        assertTrue(install >= 0 && start >= 0)
        assertTrue("RecordSteps.install must come before tracker.onAppStart", install < start)
    }

    @Test fun namesUsedAreOnesTheServerAlreadyAllows() {
        val server = File("../../backend/src/services/activationEvents.ts").readText()
        assertTrue(server.contains("'${RecordStepNames.LANDED}'"))
        assertTrue(server.contains("'${RecordStepNames.SIGNUP}'"))
        assertNotNull(server)
    }

    /** The referrer permission itself comes from the already-present library; this change adds no line to the app's own manifest. */
    @Test fun theSourceManifestGainsNoPermissionLine() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertFalse(manifest.contains("BIND_GET_INSTALL_REFERRER_SERVICE"))
        assertFalse(manifest.contains("READ_PHONE_STATE"))
        assertFalse(manifest.contains("ACCESS_COARSE_LOCATION"))
    }
}
