package com.kreativekoala.summaryai.screens

import android.app.Application
import android.content.Context
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.lifecycle.HasDefaultViewModelProviderFactory
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import com.google.gson.Gson
import com.kreativekoala.summaryai.data.api.SummaryAIApi
import com.kreativekoala.summaryai.data.local.PreferencesManager
import com.kreativekoala.summaryai.data.local.TokenManager
import com.kreativekoala.summaryai.data.repository.RecordingsRepository
import com.kreativekoala.summaryai.data.sample.SampleMeetingStore
import com.kreativekoala.summaryai.testutil.FakeSharedPreferences
import com.kreativekoala.summaryai.ui.navigation.NavIcon
import com.kreativekoala.summaryai.ui.navigation.bottomNavItems
import com.kreativekoala.summaryai.ui.theme.MeetingMindTheme
import com.kreativekoala.summaryai.util.OutputLanguageSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.ResponseBody.Companion.toResponseBody
import org.robolectric.RuntimeEnvironment
import retrofit2.HttpException
import retrofit2.Response
import java.io.File
import java.lang.reflect.ParameterizedType
import java.lang.reflect.Proxy
import java.lang.reflect.WildcardType
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A fake backend for screen tests: a dynamic proxy of [SummaryAIApi]. [answer] gets the method name and returns either a
 * JSON string (parsed into the method's real return type), any other object (returned as is), or throws. Nothing here
 * touches the network, and no LLM is ever called.
 */
class FakeApi(var answer: (method: String) -> Any?) {
    /** Calls wait here until [release] (or forever, for a load that is still on its way). Off by default. */
    @Volatile var gate: CountDownLatch? = null
    val calls = java.util.Collections.synchronizedList(mutableListOf<String>())

    fun holdCalls() { gate = CountDownLatch(1) }
    fun release() { gate?.countDown() }

    val api: SummaryAIApi = Proxy.newProxyInstance(SummaryAIApi::class.java.classLoader, arrayOf(SummaryAIApi::class.java)) { _, m, args ->
        if (m.declaringClass == Any::class.java) return@newProxyInstance when (m.name) {
            "toString" -> "FakeApi"; "hashCode" -> 0; else -> false
        }
        calls += m.name
        gate?.await(30, TimeUnit.SECONDS)
        when (val a = answer(m.name)) {
            is String -> Gson().fromJson(a, suspendReturnType(m, args))
            else -> a
        }
    } as SummaryAIApi

    private fun suspendReturnType(m: java.lang.reflect.Method, args: Array<Any?>?): java.lang.reflect.Type {
        // suspend fun f(): T compiles to f(Continuation<? super T>): Object.
        val cont = m.genericParameterTypes.lastOrNull() as? ParameterizedType ?: return m.genericReturnType
        val t = cont.actualTypeArguments[0]
        return if (t is WildcardType) t.lowerBounds.firstOrNull() ?: t.upperBounds[0] else t
    }

    companion object {
        /** What OkHttp throws with no network. Its message is raw developer text, so showing it fails the tests. */
        fun offline(): Throwable = UnknownHostException("Unable to resolve host \"summary-ai-backend.fly.dev\": No address associated with hostname")

        /** A real retrofit HttpException, with the backend's error body shape. */
        fun http(code: Int, errorCode: String? = null): Throwable {
            val body = (errorCode?.let { """{"error":{"code":"$it","message":"raw server text"}}""" } ?: "")
                .toResponseBody("application/json".toMediaType())
            return HttpException(Response.error<Any>(code, body))
        }

        fun notFound(method: String): Throwable = IllegalStateException("FakeApi: no answer for $method")
    }
}

/** Sample data for the fake backend. */
object FakeData {
    fun recordingsJson(count: Int = 6): String {
        val titles = listOf(
            "Weekly product sync", "Customer call with Acme", "1:1 with Priya", "Hiring loop debrief",
            "Quarterly planning", "Design review: onboarding", "Standup", "Board prep",
        )
        val items = (0 until count).joinToString(",") { i ->
            val status = if (i == 1) "processing" else "completed"
            """{"id":"rec-$i","user_id":"user-12345678","title":"${titles[i % titles.size]}","audio_path":null,"audio_url":null,
               "duration_seconds":${600 + i * 97},"file_size_bytes":1000,"status":"$status","language":"en","is_favorite":${i == 0},
               "recording_type":"${if (i % 2 == 0) "meeting" else "in_person"}","created_at":"2026-12-${20 + (i % 8)}T1$i:00:00Z",
               "tags":[]}"""
        }
        return """{"recordings":[$items],"meta":{"page":1,"per_page":20,"total_count":$count,"total_pages":1}}"""
    }

    const val EMPTY_RECORDINGS = """{"recordings":[],"meta":{"page":1,"per_page":20,"total_count":0,"total_pages":0}}"""
    const val FOLDERS = """{"folders":[{"id":"f1","name":"Clients","recording_count":3},{"id":"f2","name":"Team","recording_count":2}]}"""
    const val TAGS = """{"tags":[]}"""
    const val WEEKLY = """{"meetings":5,"hours_recorded":3.5,"action_items":7}"""

    /** Answers for every call the home screen makes on open. */
    fun homeAnswers(recordings: String = recordingsJson()): (String) -> Any? = { m ->
        when (m) {
            "getRecordings" -> recordings
            "getFolders" -> FOLDERS
            "getTags" -> TAGS
            "getWeeklyStats" -> WEEKLY
            else -> throw FakeApi.notFound(m)
        }
    }
}

/** Real repositories and stores wired to [FakeApi] and in-memory preferences. */
class TestGraph(val fake: FakeApi, signedIn: Boolean = true) {
    val app: Application = RuntimeEnvironment.getApplication()
    val context: Context get() = app
    val tokenManager = TokenManager(FakeSharedPreferences()).apply {
        if (signedIn) saveTokens("access-token", "refresh-token", System.currentTimeMillis() + 3_600_000, "user-12345678")
    }
    val sampleStore = SampleMeetingStore(FakeSharedPreferences())
    val recordingsRepository = RecordingsRepository(fake.api, OkHttpClient(), sampleStore, OutputLanguageSource { null }, OkHttpClient())

    val preferences: PreferencesManager by lazy {
        val file = File(app.filesDir, "test-${System.nanoTime()}.preferences_pb")
        PreferencesManager(PreferenceDataStoreFactory.create(scope = CoroutineScope(Dispatchers.IO + SupervisorJob())) { file })
    }
}

/**
 * Stands in for Hilt in screen tests: hiltViewModel() outside a NavBackStackEntry uses the owner's default factory, so
 * nested sections (Settings' voice assistant, attendee recap, default template) get view models built from fakes here.
 */
class TestViewModelOwner(private val factories: Map<Class<out ViewModel>, () -> ViewModel>) :
    ViewModelStoreOwner, HasDefaultViewModelProviderFactory {
    override val viewModelStore = ViewModelStore()
    override val defaultViewModelProviderFactory: ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T =
            (factories[modelClass] ?: error("TestViewModelOwner: no factory for ${modelClass.simpleName}"))() as T
    }
}

/**
 * The app's shell around a screen, as NavGraph draws it: the theme, a Scaffold that passes no window insets itself, and
 * the bottom navigation bar on tab screens. Keep in step with MainActivity.setContent and NavGraph's Scaffold.
 */
@Composable
fun AppShell(
    bottomNav: Boolean,
    owner: TestViewModelOwner? = null,
    content: @Composable () -> Unit,
) {
    MeetingMindTheme(darkTheme = isSystemInDarkTheme()) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Scaffold(
                contentWindowInsets = WindowInsets(0, 0, 0, 0),
                bottomBar = {
                    if (bottomNav) {
                        NavigationBar {
                            bottomNavItems(phoneEnabled = false).forEachIndexed { i, item ->
                                NavigationBarItem(
                                    selected = i == 0,
                                    onClick = {},
                                    icon = {
                                        val title = stringResource(item.titleRes)
                                        when (val icon = item.icon) {
                                            is NavIcon.Vector -> Icon(icon.unselected, contentDescription = title)
                                            is NavIcon.Resource -> Icon(painterResource(icon.resId), contentDescription = title)
                                        }
                                    },
                                    label = { Text(stringResource(item.titleRes)) },
                                )
                            }
                        }
                    }
                },
            ) { padding ->
                androidx.compose.foundation.layout.Box(Modifier.padding(padding).consumeWindowInsets(padding)) {
                    if (owner != null) CompositionLocalProvider(LocalViewModelStoreOwner provides owner) { content() } else content()
                }
            }
        }
    }
}
