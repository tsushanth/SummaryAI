package com.kreativekoala.summaryai.service.activation

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.kreativekoala.summaryai.BuildConfig
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper
import com.kreativekoala.summaryai.util.effectiveLocaleTags
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import com.kreativekoala.summaryai.util.TestInstall
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException

private const val TAG = "Activation"

/** Production sink: the Firebase Analytics instance the app already initialises. */
object FirebaseActivationSink : ActivationSink {
    override fun log(name: String, params: Map<String, Any>) = FirebaseAnalyticsHelper.logCustom(name, params)
    override fun setUserProperty(name: String, value: String) = FirebaseAnalyticsHelper.setUserProperty(name, value)
}

/**
 * Reads the Google Play install referrer (utm_* from a `&referrer=` Play link). Calls back exactly once, with null on
 * any failure or after [TIMEOUT_MS], so first-open is never blocked on Play services.
 */
class PlayReferrerFetcher(private val context: Context) : ReferrerFetcher {
    override fun fetch(onResult: (String?) -> Unit) {
        val handler = Handler(Looper.getMainLooper())
        var done = false
        fun finish(raw: String?) {
            handler.post {
                if (done) return@post
                done = true
                onResult(raw)
            }
        }
        handler.postDelayed({ finish(null) }, TIMEOUT_MS)
        try {
            val client = InstallReferrerClient.newBuilder(context.applicationContext).build()
            client.startConnection(object : InstallReferrerStateListener {
                override fun onInstallReferrerSetupFinished(responseCode: Int) {
                    val raw = try {
                        if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                            client.installReferrer.installReferrer
                        } else null
                    } catch (e: Exception) {
                        Log.w(TAG, "install referrer read failed: ${e.javaClass.simpleName}")
                        null
                    }
                    try { client.endConnection() } catch (_: Exception) { }
                    finish(raw)
                }

                override fun onInstallReferrerServiceDisconnected() = finish(null)
            })
        } catch (e: Exception) {
            Log.w(TAG, "install referrer unavailable: ${e.javaClass.simpleName}")
            finish(null)
        }
    }

    private companion object { const val TIMEOUT_MS = 8_000L }
}

object ActivationBootstrap {
    /** Wire the tracker once from Application.onCreate and run the first-open / referrer capture. */
    fun init(context: Context) {
        val app = context.applicationContext
        val prefs = app.getSharedPreferences(ActivationTracker.PREFS_NAME, Context.MODE_PRIVATE)
        // Funnel fields (install label, app language) only in a build made with -PfunnelFields=true; otherwise null and nothing changes.
        val funnel = if (BuildConfig.FUNNEL_FIELDS_ENABLED) funnelHook() else null
        val tracker = ActivationTracker(prefs, FirebaseActivationSink, funnel)
        appContext = app
        Activation.install(tracker)
        GuestFlow.init(app)
        val kind = try {
            val info = app.packageManager.getPackageInfo(app.packageName, 0)
            installKind(info.firstInstallTime, info.lastUpdateTime)
        } catch (_: Exception) { "fresh" }
        // Before onAppStart: the one-time 'landed' step goes through RecordSteps, which drops steps until it is installed.
        RecordSteps.install(
            RecordStepReporter(
                prefs, BuildConfig.VERSION_NAME, TestInstall.isTest(app),
                common = { funnel?.let { mapOf("ui_lang" to it.uiLanguage()) }.orEmpty() },
                post = ::postStep,
            )
        )
        tracker.onAppStart(kind, PlayReferrerFetcher(app))
    }

    private fun funnelHook() = FunnelHook(
        uiLanguageTag = { effectiveLocaleTags().firstOrNull() ?: java.util.Locale.getDefault().toLanguageTag() },
        post = { name, props -> RecordSteps.track(name, *props.toList().toTypedArray()) },
    )

    @Volatile private var appContext: Context? = null
    // Built on first send (an OkHttp thread), not in Application.onCreate: the encrypted store is slow to open.
    private val tokens: TokenManager? by lazy { appContext?.let { try { TokenManager(it) } catch (_: Exception) { null } } }

    /** Signed-in users' events carry their access token so the server fills `user_id`; runs on OkHttp's thread. */
    private val stepClient by lazy {
        OkHttpClient.Builder().addInterceptor { chain ->
            val header = try {
                val t = tokens ?: return@addInterceptor chain.proceed(chain.request())
                stepAuthHeader(t.accessToken, t.tokenExpiry, System.currentTimeMillis())
            } catch (_: Exception) { null }
            chain.proceed(
                if (header == null) chain.request()
                else chain.request().newBuilder().header("Authorization", header).build()
            )
        }.build()
    }

    /** Robot filtering (owner 2026-12-25): RatingKit DeviceTags as top-level keys (the route ignores keys it does not store). */
    private fun withDeviceTags(json: String): String = try {
        val c = appContext ?: return json
        val o = org.json.JSONObject(json)
        for ((k, v) in com.kreativekoala.ratingkit.DeviceTags.fields(c)) if (!o.has(k)) o.put(k, v ?: org.json.JSONObject.NULL)
        o.toString()
    } catch (_: Throwable) { json }

    private fun postStep(json: String) {
        val request = Request.Builder()
            .url(BuildConfig.API_BASE_URL + "/api/activation/events")
            .post(withDeviceTags(json).toRequestBody("application/json".toMediaType()))
            .build()
        stepClient.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = Unit
            override fun onResponse(call: Call, response: Response) = response.close()
        })
    }
}

/**
 * Funnel fields only: after a sign-in, ties this install's random id to the account with one authenticated call to the existing
 * attribution endpoint (first write wins on the server), carrying only the install label and campaign tag. Runs outside the screen's
 * scope so leaving the sign-in screen does not cancel it. A failure is silent and simply retried at the next sign-in.
 */
object AccountLink {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun send(api: SummaryAIApi) {
        val tracker = Activation.current() ?: return
        val anon = RecordSteps.anonId() ?: return
        val body = tracker.accountLinkBody(anon) ?: return
        scope.launch {
            try { if (api.postActivationAttribution(body).isSuccessful) tracker.markLinked() } catch (_: Exception) { }
        }
    }
}
