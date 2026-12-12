package com.kreativekoala.summaryai.update

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.kreativekoala.summaryai.BuildConfig
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper

private const val TAG = "InAppUpdate"

/**
 * Offers the Google Play in-app update (flexible: it downloads in the background, then a banner asks for a restart).
 *
 * Add it to the main activity in onCreate, before the activity is started:
 * `lifecycle.addObserver(InAppUpdateManager(this, canInterrupt = ..., onUpdateReady = ...))`.
 * It checks on every resume. Every failure (no Play, no network, a throwing callback) is logged and swallowed: this
 * must never crash the app or block anything. [UpdatePromptPolicy] decides whether to ask.
 *
 * Only builds installed from Play can be updated this way; the check does nothing for debug builds, adb installs
 * and sideloads.
 */
class InAppUpdateManager(
    private val activity: ComponentActivity,
    /** False while a prompt, or a restart, would hurt (see [UpdateInterruptGuard]). Read at the moment it matters. */
    private val canInterrupt: () -> Boolean,
    /** Called when an update has finished downloading and the user should be offered a restart. */
    private val onUpdateReady: () -> Unit,
) : DefaultLifecycleObserver {

    private val prefs: SharedPreferences =
        activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private val updateManager: AppUpdateManager? =
        runCatching { AppUpdateManagerFactory.create(activity) }
            .onFailure { Log.w(TAG, "Play update client unavailable: ${it.message}") }
            .getOrNull()

    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {
        runCatching { onFlowResult(it) }.onFailure { e -> Log.w(TAG, "Update result failed: ${e.message}") }
    }

    private var listenerRegistered = false
    private val installListener = InstallStateUpdatedListener { state ->
        runCatching {
            if (state.installStatus() == InstallStatus.DOWNLOADED) onDownloaded()
        }.onFailure { Log.w(TAG, "Install state failed: ${it.message}") }
    }

    override fun onResume(owner: LifecycleOwner) {
        runCatching { logCompletedIfNowInstalled() }
        val manager = updateManager ?: return
        runCatching {
            manager.appUpdateInfo
                .addOnSuccessListener { info ->
                    runCatching { handle(manager, info) }
                        .onFailure { Log.w(TAG, "Update check failed: ${it.message}") }
                }
                .addOnFailureListener { Log.i(TAG, "Update info not available: ${it.message}") }
        }.onFailure { Log.w(TAG, "Update check failed: ${it.message}") }
    }

    override fun onPause(owner: LifecycleOwner) = unregister()

    override fun onDestroy(owner: LifecycleOwner) = unregister()

    /** Installs the downloaded update and restarts the app. Does nothing if a prompt would hurt right now. */
    fun completeUpdate(): Boolean {
        val manager = updateManager ?: return false
        return try {
            if (!canInterrupt()) return false
            manager.completeUpdate()
            true
        } catch (e: Exception) {
            Log.w(TAG, "completeUpdate failed: ${e.message}")
            false
        }
    }

    private fun handle(manager: AppUpdateManager, info: AppUpdateInfo) {
        // Already downloaded (this launch or an earlier one): show the restart banner again.
        if (info.installStatus() == InstallStatus.DOWNLOADED) {
            onDownloaded()
            return
        }
        // Still downloading or about to: listen so the banner appears when it finishes.
        if (info.installStatus() == InstallStatus.PENDING || info.installStatus() == InstallStatus.DOWNLOADING) {
            register(manager)
            return
        }
        val immediate = IMMEDIATE_ENABLED && info.updatePriority() >= IMMEDIATE_MIN_PRIORITY &&
            info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)
        // An immediate update the user left must be resumed (only possible when the immediate path is switched on).
        if (immediate && info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) {
            start(manager, info, AppUpdateType.IMMEDIATE)
            return
        }
        val type = if (immediate) AppUpdateType.IMMEDIATE else AppUpdateType.FLEXIBLE
        val typeAllowed = info.isUpdateTypeAllowed(type)
        val shouldPrompt = UpdatePromptPolicy.shouldPrompt(
            installerIsPlay = installedFromPlay(),
            updateAvailable = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE,
            flexibleAllowed = typeAllowed,
            stalenessDays = info.clientVersionStalenessDays(),
            versionCode = info.availableVersionCode(),
            lastPromptedVersion = prefs.getInt(KEY_VERSION, 0),
            lastPromptedAtMillis = prefs.getLong(KEY_AT, 0L),
            nowMillis = System.currentTimeMillis(),
            canInterrupt = canInterrupt(),
        )
        if (!shouldPrompt) return
        start(manager, info, type)
    }

    private fun start(manager: AppUpdateManager, info: AppUpdateInfo, type: Int) {
        // Recorded before the dialog opens: a version is offered once a week even if the flow throws or is dismissed.
        prefs.edit()
            .putInt(KEY_VERSION, info.availableVersionCode())
            .putLong(KEY_AT, System.currentTimeMillis())
            .apply()
        if (type == AppUpdateType.FLEXIBLE) register(manager)
        val started = manager.startUpdateFlowForResult(info, launcher, AppUpdateOptions.newBuilder(type).build())
        if (started) {
            event(EVENT_SHOWN, info.availableVersionCode())
        } else {
            unregister()
        }
    }

    private fun onFlowResult(result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) {
            prefs.edit().putInt(KEY_ACCEPTED_VERSION, prefs.getInt(KEY_VERSION, 0)).apply()
            event(EVENT_ACCEPTED, prefs.getInt(KEY_VERSION, 0))
        } else {
            Log.i(TAG, "Update flow ended without install, resultCode=${result.resultCode}")
        }
    }

    private fun onDownloaded() {
        // Once per version, even if the download finished while the app was in the background and is noticed on resume.
        val version = prefs.getInt(KEY_VERSION, 0)
        if (version > 0 && prefs.getInt(KEY_DOWNLOADED_VERSION, 0) != version) {
            prefs.edit().putInt(KEY_DOWNLOADED_VERSION, version).apply()
            event(EVENT_DOWNLOADED, version)
        }
        // The banner only shows when a restart would not hurt; the next resume offers it again.
        if (!canInterrupt()) return
        onUpdateReady()
    }

    /** The app now runs the version we asked the user to install: the update completed. Logged once per version. */
    private fun logCompletedIfNowInstalled() {
        val accepted = prefs.getInt(KEY_ACCEPTED_VERSION, 0)
        if (accepted > 0 && BuildConfig.VERSION_CODE >= accepted && prefs.getInt(KEY_COMPLETED_VERSION, 0) != accepted) {
            prefs.edit().putInt(KEY_COMPLETED_VERSION, accepted).apply()
            event(EVENT_COMPLETED, accepted)
        }
    }

    private fun register(manager: AppUpdateManager) {
        if (listenerRegistered) return
        manager.registerListener(installListener)
        listenerRegistered = true
    }

    private fun unregister() {
        val manager = updateManager ?: return
        if (!listenerRegistered) return
        listenerRegistered = false
        runCatching { manager.unregisterListener(installListener) }
            .onFailure { Log.w(TAG, "Unregister failed: ${it.message}") }
    }

    private fun installedFromPlay(): Boolean = runCatching {
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.packageManager.getInstallSourceInfo(activity.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            activity.packageManager.getInstallerPackageName(activity.packageName)
        }
        installer == UpdatePromptPolicy.PLAY_INSTALLER
    }.getOrDefault(false)

    /** Scalar params only: the version code, never anything about the person. */
    private fun event(name: String, versionCode: Int? = null) {
        runCatching {
            FirebaseAnalyticsHelper.logCustom(name, versionCode?.let { mapOf("version_code" to it) } ?: emptyMap())
        }
    }

    companion object {
        private const val PREFS_NAME = "mm_inapp_update"
        private const val KEY_VERSION = "last_prompted_version"
        private const val KEY_AT = "last_prompted_at"
        private const val KEY_ACCEPTED_VERSION = "accepted_version"
        private const val KEY_DOWNLOADED_VERSION = "downloaded_version"
        private const val KEY_COMPLETED_VERSION = "completed_version"

        const val EVENT_SHOWN = "update_prompt_shown"
        const val EVENT_ACCEPTED = "update_accepted"
        const val EVENT_DOWNLOADED = "update_downloaded"
        const val EVENT_COMPLETED = "update_completed"

        /** The immediate (blocking) update type is never used unless this is switched on AND Play marks the update priority 4 or 5. */
        const val IMMEDIATE_ENABLED = false
        const val IMMEDIATE_MIN_PRIORITY = 4
    }
}
