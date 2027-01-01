package com.kreativekoala.summaryai.ui.settings

import java.util.Locale
import android.content.Intent
import android.net.Uri
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.os.LocaleListCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.compose.ui.graphics.Color
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.preferences.ThemeMode
import com.kreativekoala.summaryai.domain.model.User
import com.kreativekoala.summaryai.ui.components.MmCard
import com.kreativekoala.summaryai.ui.components.MmSectionHeader
import com.kreativekoala.summaryai.ui.components.MmStatusPill
import com.kreativekoala.crosspromokit.analytics.CrossPromoEvent
import com.kreativekoala.crosspromokit.models.AppId
import com.kreativekoala.crosspromokit.view.CrossPromoSection
import com.kreativekoala.summaryai.service.FirebaseAnalyticsHelper

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel = hiltViewModel(),
    onCalendarClick: () -> Unit,
    onIntegrationsClick: () -> Unit = {},
    onSignOut: () -> Unit,
    // The sections with their own view models. Screen tests pass ones built on fakes (hiltViewModel needs a Hilt activity).
    voiceAssistantSection: @Composable () -> Unit = { VoiceAssistantSection() },
    attendeeRecapSection: @Composable () -> Unit = { AttendeeRecapSection() },
    defaultTemplateSection: @Composable () -> Unit = { com.kreativekoala.summaryai.ui.intelligence.DefaultSummaryTemplateSection() },
) {
    val uiState by viewModel.uiState.collectAsState()
    val context = LocalContext.current

    var showSignOutDialog by remember { mutableStateOf(false) }
    var showDeleteAccountDialog by remember { mutableStateOf(false) }
    var showLanguageDialog by remember { mutableStateOf(false) }

    // Every shipped language, each shown by its own name (endonym) so a person can find theirs in any UI language.
    // Keep in sync with xml/locales_config.xml (LocalizationParityTest covers the resource folders).
    val languages = remember { SUPPORTED_LANGUAGE_TAGS.map { it to languageEndonym(it) } }
    val storedTag = AppCompatDelegate.getApplicationLocales().toLanguageTags()
    val currentLocaleTag = storedTag.ifEmpty {
        val device = Locale.getDefault()
        matchSupportedTag(device) ?: "en"
    }
    val currentLanguageName = languages.firstOrNull { it.first == currentLocaleTag }?.second ?: languageEndonym("en")

    LaunchedEffect(uiState.signedOut) {
        if (uiState.signedOut) {
            onSignOut()
        }
    }

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.settings)) }
            )
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState())
        ) {
            // Account Section
            uiState.user?.let { user ->
                SettingsSection(title = stringResource(R.string.account)) {
                    AccountCard(user = user)
                    HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                    // Google Play's own manage/cancel page; the exit question asks when the user comes back.
                    SettingsItem(
                        icon = Icons.Default.CreditCard,
                        title = "Manage subscription",
                        subtitle = "Google Play",
                        onClick = {
                            if (!com.kreativekoala.summaryai.feedback.SubscriptionPage.open(context)) {
                                com.kreativekoala.summaryai.ui.components.TapFeedback.show(context, R.string.tap_subscription_page_unavailable)
                                // i18n-ok: failure report, never shown
                                com.kreativekoala.summaryai.FailureReporter.failure("subscription_page", message = "Play subscription page did not open")
                            }
                        },
                        trailing = { Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp)) }
                    )
                }
            }

            // In-meeting voice assistant on/off
            voiceAssistantSection()

            // Attendee recap email on/off: draws nothing unless the server switch is on for this account
            attendeeRecapSection()

            // Appearance Section
            SettingsSection(title = stringResource(R.string.appearance)) {
                ThemeSelector(
                    currentMode = uiState.themeMode,
                    onModeSelected = viewModel::setThemeMode
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                // Per-user off switch for the "summary is ready" push (push/SummaryPushNotifications.kt).
                var summaryPushOn by remember { mutableStateOf(com.kreativekoala.summaryai.push.SummaryPushNotifications.isOn(context)) }
                SettingsItem(
                    icon = Icons.Default.Notifications,
                    title = stringResource(R.string.summary_push_title),
                    onClick = {
                        summaryPushOn = !summaryPushOn
                        com.kreativekoala.summaryai.push.SummaryPushNotifications.setOn(context, summaryPushOn)
                    },
                    trailing = {
                        Switch(checked = summaryPushOn, onCheckedChange = {
                            summaryPushOn = it
                            com.kreativekoala.summaryai.push.SummaryPushNotifications.setOn(context, it)
                        })
                    }
                )
            }

            // Default summary template
            defaultTemplateSection()

            // Language Section
            SettingsSection(title = stringResource(R.string.language)) {
                SettingsItem(
                    icon = Icons.Default.Language,
                    title = stringResource(R.string.language),
                    subtitle = currentLanguageName,
                    onClick = { showLanguageDialog = true }
                )
            }

            // Integrations Section
            SettingsSection(title = stringResource(R.string.integrations)) {
                SettingsItem(
                    icon = Icons.Default.CalendarMonth,
                    title = stringResource(R.string.connect_calendar),
                    subtitle = if (uiState.hasCalendarConnected) stringResource(R.string.connected) else stringResource(R.string.calendar_sync_subtitle),
                    onClick = onCalendarClick
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.Default.Share,
                    title = stringResource(R.string.integrations_title),
                    subtitle = stringResource(R.string.settings_integrations_subtitle),
                    onClick = onIntegrationsClick
                )
            }

            // Legal Section
            SettingsSection(title = stringResource(R.string.legal)) {
                SettingsItem(
                    icon = Icons.Default.PrivacyTip,
                    title = stringResource(R.string.privacy_policy),
                    onClick = {
                        com.kreativekoala.summaryai.ui.components.TapFeedback.openLink(
                            context, "https://kreativekoala.llc/privacy", R.string.tap_no_app_for_link, "privacy_link"
                        )
                    },
                    trailing = { Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp)) }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.Default.Description,
                    title = stringResource(R.string.terms_of_service),
                    onClick = {
                        com.kreativekoala.summaryai.ui.components.TapFeedback.openLink(
                            context, "https://kreativekoala.llc/terms", R.string.tap_no_app_for_link, "terms_link"
                        )
                    },
                    trailing = { Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp)) }
                )
            }

            // About Section
            SettingsSection(title = stringResource(R.string.about)) {
                SettingsItem(
                    icon = Icons.Default.Info,
                    title = stringResource(R.string.version),
                    subtitle = uiState.appVersion
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.Default.Build,
                    title = stringResource(R.string.build),
                    subtitle = uiState.buildNumber
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.AutoMirrored.Filled.HelpOutline,
                    title = stringResource(R.string.help_faq),
                    onClick = {
                        // No FAQ screen yet: say so and point at Send feedback instead of doing nothing.
                        com.kreativekoala.summaryai.ui.components.TapFeedback.show(context, R.string.tap_help_unavailable)
                    }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.Default.Feedback,
                    title = "Send feedback",
                    subtitle = "What is not working for you?",
                    onClick = {
                        if (!com.kreativekoala.summaryai.feedback.ExitFeedback.onSettingsFeedback(context)) {
                            com.kreativekoala.summaryai.ui.components.TapFeedback.show(context, R.string.tap_feedback_unavailable)
                        }
                    }
                )
                HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
                SettingsItem(
                    icon = Icons.Default.Email,
                    title = stringResource(R.string.contact_us),
                    onClick = {
                        com.kreativekoala.summaryai.ui.components.TapFeedback.openLink(
                            context, "https://kreativekoala.llc/contact", R.string.tap_no_app_for_link, "contact_link"
                        )
                    },
                    trailing = { Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp)) }
                )
            }

            // Sign Out Section
            Spacer(modifier = Modifier.height(16.dp))

            Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                Button(
                    onClick = { showSignOutDialog = true },
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp),
                    shape = MaterialTheme.shapes.large,
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer
                    )
                ) {
                    Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = null)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(stringResource(R.string.sign_out))
                }

                Spacer(modifier = Modifier.height(8.dp))

                TextButton(
                    onClick = { showDeleteAccountDialog = true },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        stringResource(R.string.delete_account),
                        color = MaterialTheme.colorScheme.error
                    )
                }
            }

            CrossPromoSection(
                currentApp = AppId.MEETINGMIND,
                onPromoTapped = { app ->
                    FirebaseAnalyticsHelper.logCrossPromoTap(CrossPromoEvent.params(AppId.MEETINGMIND, app, placement = "settings"))
                },
            )

            Spacer(modifier = Modifier.height(32.dp))
        }

        // Sign Out Dialog
        if (showSignOutDialog) {
            AlertDialog(
                onDismissRequest = { showSignOutDialog = false },
                title = { Text(stringResource(R.string.sign_out)) },
                text = { Text(stringResource(R.string.sign_out_confirm)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showSignOutDialog = false
                            viewModel.signOut()
                        }
                    ) {
                        Text(stringResource(R.string.sign_out))
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showSignOutDialog = false }) {
                        Text(stringResource(R.string.cancel))
                    }
                }
            )
        }

        // Language Dialog
        if (showLanguageDialog) {
            AlertDialog(
                onDismissRequest = { showLanguageDialog = false },
                title = { Text(stringResource(R.string.language_picker_title)) },
                text = {
                    Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                        languages.forEach { (code, languageName) ->
                            val isCurrent = currentLocaleTag == code
                            val pick = {
                                AppCompatDelegate.setApplicationLocales(
                                    LocaleListCompat.forLanguageTags(code)
                                )
                                showLanguageDialog = false
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 48.dp)
                                    .selectable(selected = isCurrent, role = Role.RadioButton, onClick = pick),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                RadioButton(selected = isCurrent, onClick = null)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = languageName,
                                    style = MaterialTheme.typography.bodyLarge
                                )
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { showLanguageDialog = false }) {
                        Text(stringResource(R.string.cancel))
                    }
                }
            )
        }

        // Delete Account Dialog
        if (showDeleteAccountDialog) {
            AlertDialog(
                onDismissRequest = { showDeleteAccountDialog = false },
                title = { Text(stringResource(R.string.delete_account)) },
                text = { Text(stringResource(R.string.delete_account_warning)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showDeleteAccountDialog = false
                            viewModel.deleteAccount()
                        },
                        enabled = !uiState.isDeleting
                    ) {
                        Text(stringResource(R.string.delete_account), color = MaterialTheme.colorScheme.error)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showDeleteAccountDialog = false }) {
                        Text(stringResource(R.string.cancel))
                    }
                }
            )
        }
    }
}

@Composable
private fun SettingsSection(
    title: String,
    content: @Composable ColumnScope.() -> Unit
) {
    Column(modifier = Modifier.padding(vertical = 8.dp)) {
        MmSectionHeader(
            title = title,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
        )
        MmCard(modifier = Modifier.padding(horizontal = 16.dp)) {
            Column(content = content)
        }
    }
}

@Composable
private fun SettingsItem(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable (() -> Unit)? = null
) {
    Surface(
        onClick = onClick ?: {},
        enabled = onClick != null,
        color = Color.Transparent
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 56.dp)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.width(16.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyLarge
                )
                subtitle?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            trailing?.invoke()
        }
    }
}

@Composable
private fun AccountCard(user: User) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // Avatar
        Surface(
            modifier = Modifier.size(50.dp),
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.primaryContainer
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(
                    text = user.initials,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onPrimaryContainer
                )
            }
        }

        Spacer(modifier = Modifier.width(12.dp))

        Column(modifier = Modifier.weight(1f)) {
            user.fullName?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.titleMedium
                )
            }
            Text(
                text = user.email,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Text(
                text = stringResource(R.string.via_provider, stringResource(user.provider.labelRes)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun ThemeSelector(
    currentMode: ThemeMode,
    onModeSelected: (ThemeMode) -> Unit
) {
    Column {
        ThemeOption(
            icon = Icons.Default.LightMode,
            title = stringResource(R.string.theme_light),
            subtitle = stringResource(R.string.theme_light_subtitle),
            isSelected = currentMode == ThemeMode.LIGHT,
            onClick = { onModeSelected(ThemeMode.LIGHT) }
        )
        HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
        ThemeOption(
            icon = Icons.Default.DarkMode,
            title = stringResource(R.string.theme_dark),
            subtitle = stringResource(R.string.theme_dark_subtitle),
            isSelected = currentMode == ThemeMode.DARK,
            onClick = { onModeSelected(ThemeMode.DARK) }
        )
        HorizontalDivider(modifier = Modifier.padding(start = 56.dp))
        ThemeOption(
            icon = Icons.Default.SettingsBrightness,
            title = stringResource(R.string.theme_system),
            subtitle = stringResource(R.string.theme_system_subtitle),
            isSelected = currentMode == ThemeMode.SYSTEM,
            onClick = { onModeSelected(ThemeMode.SYSTEM) }
        )
    }
}

@Composable
private fun ThemeOption(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String,
    isSelected: Boolean,
    onClick: () -> Unit
) {
    Surface(onClick = onClick, color = Color.Transparent) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .defaultMinSize(minHeight = 56.dp)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.width(16.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            if (isSelected) {
                Icon(
                    imageVector = Icons.Default.Check,
                    contentDescription = stringResource(R.string.selected),
                    tint = MaterialTheme.colorScheme.primary
                )
            }
        }
    }
}

/** Languages offered in the in-app picker: the shipped resource folders. Same set as xml/locales_config.xml. */
internal val SUPPORTED_LANGUAGE_TAGS = listOf(
    "en", "es", "fr", "de", "ja", "zh-CN", "ko", "pt-BR", "it", "hi",
    "ar", "id", "ms", "nl", "pl", "ru", "th", "tl", "tr", "vi",
    "cs", "el", "fi", "hu", "ro", "sv", "uk", "pt", "zh-TW", "zh-HK",
    "he", "da", "nb", "bg", "hr", "sk", "sl", "sr", "lt", "lv",
    "ca", "bn", "ta", "te", "mr", "gu", "kn", "ml", "fa", "sw",
    "af", "az", "be", "bs", "et", "eu", "gl", "hy", "is", "ka",
    "kk", "mk", "mn", "ne", "pa", "si", "sq", "ur",
    "zu", "my", "km", "lo", "am", "ky", "uz"
)

/**
 * The picker entry for a device locale, or null if none fits. Chinese is split by script: Traditional (zh-Hant, or the
 * regions TW/HK/MO) must never land on Simplified zh-CN just because the language code is "zh".
 */
internal fun matchSupportedTag(device: Locale): String? {
    SUPPORTED_LANGUAGE_TAGS.firstOrNull { it.equals(device.toLanguageTag(), ignoreCase = true) }?.let { return it }
    if (device.language == "zh") {
        val traditional = device.script.equals("Hant", ignoreCase = true) ||
            (device.script.isEmpty() && device.country.uppercase() in setOf("TW", "HK", "MO"))
        return when {
            traditional && device.country.uppercase() in setOf("HK", "MO") -> "zh-HK" // i18n-ok: locale tag
            traditional -> "zh-TW" // i18n-ok: locale tag
            else -> "zh-CN" // i18n-ok: locale tag
        }
    }
    // Legacy codes: Hebrew is "iw" and Norwegian "no" on older Android/Java.
    val language = when (device.language) { "iw" -> "he"; "no" -> "nb"; else -> device.language } // i18n-ok: locale tag
    return SUPPORTED_LANGUAGE_TAGS.firstOrNull { it == language }
        ?: SUPPORTED_LANGUAGE_TAGS.firstOrNull { it.substringBefore('-') == language }
}

/** Chinese variants are named by script, because the system's display name ("中文 (台灣)") hides which script is used. */
private val CHINESE_ENDONYMS = mapOf(
    "zh-CN" to "简体中文",
    "zh-TW" to "繁體中文（台灣）",
    "zh-HK" to "繁體中文（香港）"
)

/** The language's own name, for example "Deutsch" or "Русский". */
internal fun languageEndonym(tag: String): String {
    CHINESE_ENDONYMS[tag]?.let { return it }
    val locale = Locale.forLanguageTag(tag)
    return locale.getDisplayName(locale).replaceFirstChar { it.titlecase(locale) }
}
