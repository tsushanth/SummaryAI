package com.kreativekoala.summaryai.ui.meetings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.*
import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.ui.botplan.BotPlanSection
import com.kreativekoala.summaryai.ui.botplan.BotPlanViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JoinMeetingScreen(
    viewModel: JoinMeetingViewModel = hiltViewModel(),
    onNavigateBack: () -> Unit,
    onMeetingJoined: (recordingId: String?) -> Unit,
    showAsTab: Boolean = false,
    botPlan: BotPlanViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    LaunchedEffect(Unit) { botPlan.opened() }

    LaunchedEffect(Unit) {
        viewModel.loadCoachingState()
    }

    LaunchedEffect(uiState.meetingJoined) {
        if (uiState.meetingJoined) {
            onMeetingJoined(uiState.joinedRecordingId)
        }
    }

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            // Out of free bot time: the offer says the same and more. Everybody else gets the message as before.
            if (!uiState.errorIsBotCap || !botPlan.refused()) snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.join),
                        style = MaterialTheme.typography.headlineMedium
                    )
                },
                navigationIcon = {
                    if (!showAsTab) {
                        IconButton(onClick = onNavigateBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                        }
                    }
                }
            )
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(16.dp))

            // Icon at top - purple circle with video icon
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Videocam,
                    contentDescription = null,
                    modifier = Modifier.size(36.dp),
                    tint = MaterialTheme.colorScheme.onPrimaryContainer
                )
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Title
            Text(
                text = stringResource(R.string.join_meeting),
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold
            )

            Spacer(modifier = Modifier.height(8.dp))

            // Description
            Text(
                text = stringResource(R.string.join_meeting_desc),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(32.dp))

            // Draws nothing unless this month's bot time is used up and the plan is switched on.
            BotPlanSection(botPlan)

            // Meeting URL input
            Text(
                text = stringResource(R.string.meeting_url),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            )

            OutlinedTextField(
                value = uiState.meetingUrl,
                onValueChange = viewModel::updateMeetingUrl,
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text(stringResource(R.string.meeting_url_placeholder)) },
                leadingIcon = {
                    Icon(
                        Icons.Default.Link,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary
                    )
                },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                colors = OutlinedTextFieldDefaults.colors(
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow
                )
            )

            // A Zoom link without its passcode: advice only, the button still sends the bot.
            if (ZoomLink.missingPasscode(uiState.meetingUrl)) {
                Text(
                    text = stringResource(R.string.zoom_no_passcode_warning),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onTertiaryContainer,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 8.dp)
                        .clip(MaterialTheme.shapes.small)
                        .background(MaterialTheme.colorScheme.tertiaryContainer)
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }

            Spacer(modifier = Modifier.height(20.dp))

            // Bot Name input
            Text(
                text = stringResource(R.string.bot_name),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth()
            )
            Text(
                text = stringResource(R.string.optional),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            )

            OutlinedTextField(
                value = uiState.botName,
                onValueChange = viewModel::updateBotName,
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text(stringResource(R.string.app_name)) },
                leadingIcon = {
                    Icon(
                        Icons.Default.Person,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                colors = OutlinedTextFieldDefaults.colors(
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow
                )
            )

            Text(
                text = stringResource(R.string.bot_name_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp)
            )

            Spacer(modifier = Modifier.height(20.dp))

            // Transcription language (Auto-detect by default, remembered for next time)
            var showLanguageDialog by remember { mutableStateOf(false) }
            Text(
                text = stringResource(R.string.meeting_language_label),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
            )
            MeetingLanguageField(
                selected = uiState.transcriptionLanguage,
                catalog = uiState.languageCatalog,
                onClick = { showLanguageDialog = true },
                enabled = !uiState.isJoining
            )
            Text(
                text = meetingLanguageHint(uiState.transcriptionLanguage, uiState.languageCatalog),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp)
            )
            uiState.suggestedLanguage?.let { suggested ->
                MeetingLanguageSuggestion(
                    languageName = meetingLanguageLabel(suggested, uiState.languageCatalog),
                    onApply = viewModel::applySuggestedLanguage,
                    enabled = !uiState.isJoining,
                )
            }
            if (showLanguageDialog) {
                MeetingLanguageDialog(
                    selected = uiState.transcriptionLanguage,
                    catalog = uiState.languageCatalog,
                    onSelect = {
                        viewModel.setTranscriptionLanguage(it)
                        showLanguageDialog = false
                    },
                    onDismiss = { showLanguageDialog = false }
                )
            }

            Spacer(modifier = Modifier.height(20.dp))

            // AI Coach toggle
            val activity = LocalContext.current as? Activity
            com.kreativekoala.summaryai.ui.coaching.CoachingToggleCard(
                enabled = uiState.coachingEnabled,
                onEnabledChange = viewModel::setCoachingEnabled,
                persona = uiState.coachingPersona,
                onPersonaChange = viewModel::setCoachingPersona,
                creditBalance = uiState.coachingCredits,
                isLoadingBalance = uiState.isLoadingCoachingCredits,
                onGetMoreCredits = {
                    activity?.let { viewModel.purchaseCoachingSubscription(it) }
                }
            )
            if (uiState.coachingEnabled) {
                Text(
                    text = stringResource(
                        if (uiState.languageCatalog.liveCaptionsDelayed(uiState.transcriptionLanguage)) R.string.coach_delayed_language
                        else R.string.coach_join_hint
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 4.dp)
                )
            }

            Spacer(modifier = Modifier.height(24.dp))

            // Join Meeting button. Sending a bot is when a notification is worth asking for (Android 13+): the bot may wait in
            // a waiting room and the app tells the user to let it in. The bot is sent whatever the answer.
            val context = LocalContext.current
            val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
                viewModel.joinMeeting()
            }
            Button(
                onClick = {
                    val needsAsk = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    if (needsAsk) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS) else viewModel.joinMeeting()
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp),
                enabled = uiState.meetingUrl.isNotBlank() && !uiState.isJoining,
                shape = MaterialTheme.shapes.medium,
            ) {
                if (uiState.isJoining) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(24.dp),
                        strokeWidth = 2.dp,
                        color = MaterialTheme.colorScheme.onPrimary
                    )
                } else {
                    Icon(
                        Icons.Default.Videocam,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(stringResource(R.string.join_meeting))
                }
            }

            Spacer(modifier = Modifier.height(32.dp))

            // Supported Platforms section
            Text(
                text = stringResource(R.string.supported_platforms),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.height(12.dp))

            // Platform icons row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                PlatformIcon(name = "Zoom", color = Color(0xFF2D8CFF))
                PlatformIcon(name = "Teams", color = Color(0xFF5059C9))
                PlatformIcon(name = "Meet", color = Color(0xFF00897B))
                PlatformIcon(name = "Webex", color = Color(0xFF00BCF2))
            }

            Spacer(modifier = Modifier.height(24.dp))
        }
    }
}

@Composable
private fun PlatformIcon(name: String, color: Color) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .background(color),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = name.first().toString(),
                style = MaterialTheme.typography.titleMedium,
                color = Color.White
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = name,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
