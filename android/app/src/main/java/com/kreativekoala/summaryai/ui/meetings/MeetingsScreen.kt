package com.kreativekoala.summaryai.ui.meetings

import com.kreativekoala.summaryai.util.LocaleDates
import com.kreativekoala.summaryai.util.ServerTime
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.LanguageCatalog
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import com.kreativekoala.summaryai.domain.model.Meeting
import com.kreativekoala.summaryai.ui.components.MmCard
import com.kreativekoala.summaryai.ui.components.MmEmptyState
import com.kreativekoala.summaryai.ui.components.MmStatusPill
import com.kreativekoala.summaryai.ui.components.SkeletonCardList
import com.kreativekoala.summaryai.ui.navigation.LocalTabReselection
import java.time.ZoneId
import java.util.*

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MeetingsScreen(
    viewModel: MeetingsViewModel = hiltViewModel(),
    onJoinMeetingClick: () -> Unit,
    onRecordingClick: (String) -> Unit,
    onConnectCalendarClick: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsState()
    val listState = rememberLazyListState()

    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { viewModel.onShown() }
    }

    // Handle tab re-selection - scroll to top for visual feedback
    val tabReselection = LocalTabReselection.current
    val reselectionCounter = tabReselection.reselectionCounter
    LaunchedEffect(reselectionCounter) {
        if (reselectionCounter > 0) {
            listState.animateScrollToItem(0)
        }
    }

    // Error handling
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
            CenterAlignedTopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.calendar),
                        style = MaterialTheme.typography.headlineMedium
                    )
                }
            )
        }
    ) { paddingValues ->
        if (uiState.isLoading) {
            SkeletonCardList(
                count = 3,
                modifier = Modifier.padding(paddingValues),
                loadingDescription = stringResource(R.string.ui_loading)
            )
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                uiState.brokenCalendar?.let { broken ->
                    item { CalendarReconnectCard(broken, onReconnect = onConnectCalendarClick) }
                }

                // Calendar connected banner - iOS style
                if (uiState.hasCalendarConnected) {
                    item {
                        CalendarConnectedBanner(
                            email = uiState.calendarConnections.firstOrNull { it.syncEnabled }?.providerEmail ?: "Connected",
                            onRefresh = viewModel::refresh
                        )
                    }
                } else if (uiState.brokenCalendar == null) {
                    item {
                        ConnectCalendarCardIOS(onClick = onConnectCalendarClick)
                    }
                }

                // Manual join card — paste a Zoom/Meet/Teams link to send the
                // bot to a meeting that isn't on the connected calendar. Matches
                // the iOS MeetingsView "Join a Meeting" card.
                item {
                    JoinMeetingCard(onClick = onJoinMeetingClick)
                }

                // Upcoming meetings section
                if (uiState.upcomingMeetings.isNotEmpty()) {
                    item {
                        Text(
                            text = stringResource(R.string.upcoming),
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 8.dp, bottom = 4.dp)
                        )
                    }

                    items(
                        items = uiState.upcomingMeetings,
                        key = { it.id }
                    ) { meeting ->
                        MeetingCardIOS(
                            meeting = meeting,
                            onToggleAutoJoin = { viewModel.toggleAutoJoin(meeting) },
                            catalog = uiState.languageCatalog,
                            onLanguageSelected = { viewModel.setMeetingLanguage(meeting, it) },
                            onRecordingClick = meeting.recordingId?.let { { onRecordingClick(it) } }
                        )
                    }
                } else if (uiState.hasCalendarConnected) {
                    item {
                        EmptyMeetingsContentIOS()
                    }
                }
            }
        }
    }
}

@Composable
private fun CalendarConnectedBanner(
    email: String,
    onRefresh: () -> Unit
) {
    MmCard(containerColor = MaterialTheme.colorScheme.secondaryContainer) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Default.Check,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.size(24.dp)
                )
            }

            Spacer(modifier = Modifier.width(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.calendar_connected),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSecondaryContainer
                )
                Text(
                    text = email,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSecondaryContainer
                )
            }

            IconButton(onClick = onRefresh) {
                Icon(
                    Icons.Default.Refresh,
                    contentDescription = stringResource(R.string.refresh),
                    tint = MaterialTheme.colorScheme.onSecondaryContainer
                )
            }
        }
    }
}

/** The person believes the calendar is connected, so this says it is not and what to do. */
@Composable
internal fun CalendarReconnectCard(connection: CalendarConnection, onReconnect: () -> Unit) {
    MmCard(containerColor = MaterialTheme.colorScheme.errorContainer) {
        Text(
            text = stringResource(R.string.calendar_needs_reconnect, connection.providerDisplayName),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onErrorContainer,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp)
        )
        TextButton(onClick = onReconnect, modifier = Modifier.padding(horizontal = 4.dp)) {
            Text(stringResource(R.string.calendar_reconnect), color = MaterialTheme.colorScheme.onErrorContainer)
        }
    }
}

@Composable
private fun ConnectCalendarCardIOS(onClick: () -> Unit) {
    MmCard {
        MmEmptyState(
            icon = Icons.Default.CalendarMonth,
            title = stringResource(R.string.connect_calendar),
            message = stringResource(R.string.connect_calendar_desc),
            actionLabel = stringResource(R.string.connect_calendar),
            onAction = onClick
        )
    }
}

@Composable
private fun MeetingCardIOS(
    meeting: Meeting,
    onToggleAutoJoin: () -> Unit,
    catalog: LanguageCatalog,
    onLanguageSelected: (String) -> Unit,
    onRecordingClick: (() -> Unit)?
) {
    var showLanguageDialog by remember { mutableStateOf(false) }
    // A meeting that never had a language follows the user's saved default.
    val shownLanguage = meeting.transcriptionLanguage ?: catalog.defaultLanguage
    MmCard {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Text(
                text = meeting.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            Spacer(modifier = Modifier.height(8.dp))

            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Default.Schedule,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
                Spacer(modifier = Modifier.width(4.dp))
                Text(
                    text = meeting.startTime?.let { meetingTimeText(it, meeting.endTime) }
                        ?: stringResource(R.string.now),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            if (meeting.platform != null) {
                Spacer(modifier = Modifier.height(8.dp))
                MmStatusPill(text = meeting.platformDisplayName ?: stringResource(R.string.meeting_platform_unknown))
            }

            HorizontalDivider(
                modifier = Modifier.padding(vertical = 12.dp),
                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)
            )

            // Auto-record toggle row; the whole row toggles so the target is 48dp+
            val autoRecordLabel = stringResource(R.string.auto_record)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp)
                    .toggleable(
                        value = meeting.autoJoin,
                        role = Role.Switch,
                        onValueChange = { onToggleAutoJoin() }
                    ),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = autoRecordLabel,
                    style = MaterialTheme.typography.bodyMedium
                )
                Switch(
                    checked = meeting.autoJoin,
                    onCheckedChange = null
                )
            }

            // Transcription language for this meeting (applied when the bot joins)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .defaultMinSize(minHeight = 48.dp)
                    .clickable(role = Role.Button) { showLanguageDialog = true },
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = stringResource(R.string.meeting_language_label),
                    style = MaterialTheme.typography.bodyMedium
                )
                Text(
                    text = meetingLanguageLabel(shownLanguage, catalog),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary
                )
            }
            if (showLanguageDialog) {
                MeetingLanguageDialog(
                    selected = shownLanguage,
                    catalog = catalog,
                    onSelect = {
                        showLanguageDialog = false
                        onLanguageSelected(it)
                    },
                    onDismiss = { showLanguageDialog = false }
                )
            }

            if (onRecordingClick != null) {
                Spacer(modifier = Modifier.height(8.dp))
                TextButton(
                    onClick = onRecordingClick,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text(stringResource(R.string.view_recording))
                }
            }
        }
    }
}

@Composable
private fun EmptyMeetingsContentIOS() {
    MmEmptyState(
        icon = Icons.Default.EventAvailable,
        title = stringResource(R.string.no_upcoming_meetings),
        message = stringResource(R.string.calendar_no_video_meetings)
    )
}

/** Start of a meeting in the device's time zone; an all-day calendar event shows its date and no time. */
internal fun meetingTimeText(start: String, end: String?): String {
    ServerTime.allDayDate(start, end)?.let { day ->
        return LocaleDates.weekdayMonthDay(Date.from(day.atStartOfDay(ZoneId.systemDefault()).toInstant()))
    }
    return ServerTime.date(start)?.let { LocaleDates.weekdayMonthDayTime(it) } ?: start
}

@Composable
private fun JoinMeetingCard(onClick: () -> Unit) {
    MmCard(onClick = onClick) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    Icons.Default.VideoCall,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.size(24.dp)
                )
            }

            Spacer(modifier = Modifier.width(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.join_meeting),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
                Text(
                    text = stringResource(R.string.join_meeting_desc),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            Icon(
                Icons.Default.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}
