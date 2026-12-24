package com.kreativekoala.summaryai.ui.calendar

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.domain.model.CalendarConnection
import com.kreativekoala.summaryai.ui.components.MmCard
import com.kreativekoala.summaryai.ui.components.SkeletonCardList

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CalendarIntegrationScreen(
    viewModel: CalendarViewModel = hiltViewModel(),
    onNavigateBack: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsState()
    val context = LocalContext.current

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    // The browser came back with a result: say how it went. A failure must not look like nothing happened.
    val calendarReturn by viewModel.calendarReturn.collectAsState()
    val returnMessage = when (val result = calendarReturn) {
        is CalendarReturn.Connected -> stringResource(
            R.string.calendar_return_connected,
            stringResource(
                when (result.provider) {
                    "google" -> R.string.google_calendar
                    "microsoft" -> R.string.microsoft_outlook
                    else -> R.string.calendar_integration
                }
            )
        )
        is CalendarReturn.Failed -> stringResource(CalendarReturn.errorMessage(result.code))
        null -> null
    }
    LaunchedEffect(calendarReturn) {
        val shown = calendarReturn ?: return@LaunchedEffect
        viewModel.onCalendarReturn(shown)
        returnMessage?.let {
            // Consumed also when the person leaves while the message is up, so it is not shown again later.
            try {
                snackbarHostState.showSnackbar(it, duration = SnackbarDuration.Long)
            } finally {
                viewModel.consumeCalendarReturn(shown)
            }
        }
    }

    // A calendar was just connected: say whether, and when, its next meeting will be recorded.
    val justConnected = uiState.justConnected
    val confirmation = justConnected?.let { autoJoinStatusText(it) }
    LaunchedEffect(justConnected) {
        if (justConnected == null) return@LaunchedEffect
        try {
            confirmation?.let { snackbarHostState.showSnackbar(it, duration = SnackbarDuration.Long) }
        } finally {
            viewModel.onConnectedConfirmationShown()
        }
    }

    // Sign-in happens in the browser: reload on return, so a calendar that was just connected shows up.
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) viewModel.loadConnections()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Handle OAuth URL
    LaunchedEffect(uiState.oauthUrl) {
        uiState.oauthUrl?.let { url ->
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            try {
                context.startActivity(intent)
            } catch (e: ActivityNotFoundException) {
                viewModel.onNoBrowser()
            }
            viewModel.clearOAuthUrl()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.calendar_integration)) },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                }
            )
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .padding(16.dp)
        ) {
            Text(
                text = stringResource(R.string.calendar_integration_desc),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )

            Spacer(modifier = Modifier.height(24.dp))

            if (uiState.isLoading) {
                SkeletonCardList(count = 2, modifier = Modifier.padding(0.dp))
            } else {
                // Connected calendars
                uiState.connections.forEach { connection ->
                    ConnectedCalendarItem(
                        connection = connection,
                        onReconnect = { if (connection.isGoogle) viewModel.connectGoogle() else viewModel.connectMicrosoft() },
                        onDisconnect = { viewModel.disconnect(connection.provider) },
                        onAutoJoinChange = { on -> viewModel.setAutoJoin(connection.provider, on) }
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                }

                // Available providers to connect
                val connectedProviders = uiState.connections.map { it.provider.lowercase() }

                if ("google" !in connectedProviders) {
                    CalendarProviderItem(
                        name = stringResource(R.string.google_calendar),
                        icon = Icons.Default.Event,
                        iconTint = Color(0xFFDB4437),
                        onClick = { viewModel.connectGoogle() }
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                }

                if ("microsoft" !in connectedProviders) {
                    CalendarProviderItem(
                        name = stringResource(R.string.microsoft_outlook),
                        icon = Icons.Default.Email,
                        iconTint = Color(0xFF0078D4),
                        onClick = { viewModel.connectMicrosoft() }
                    )
                }
            }
        }
    }
}

@Composable
private fun ConnectedCalendarItem(
    connection: CalendarConnection,
    onReconnect: () -> Unit,
    onDisconnect: () -> Unit,
    onAutoJoinChange: (Boolean) -> Unit
) {
    var showDisconnectDialog by remember { mutableStateOf(false) }

    MmCard {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = if (connection.isGoogle) Icons.Default.Event else Icons.Default.Email,
                contentDescription = null,
                tint = if (connection.isGoogle) Color(0xFFDB4437) else Color(0xFF0078D4),
                modifier = Modifier.size(24.dp)
            )

            Spacer(modifier = Modifier.width(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = connection.providerDisplayName,
                    style = MaterialTheme.typography.titleMedium
                )
                connection.providerEmail?.let { email ->
                    Text(
                        text = email,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            TextButton(
                modifier = Modifier.heightIn(min = 48.dp),
                onClick = { showDisconnectDialog = true },
                colors = ButtonDefaults.textButtonColors(
                    contentColor = MaterialTheme.colorScheme.error
                )
            ) {
                Text(stringResource(R.string.disconnect))
            }
        }
        // The easy off switch for the meeting bot joining this calendar's meetings by itself.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = stringResource(R.string.calendar_auto_join_label),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f)
            )
            Switch(checked = connection.autoJoin, onCheckedChange = onAutoJoinChange)
        }
        autoJoinStatusText(connection)?.let { status ->
            Text(
                text = status,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)
            )
        }
        if (!connection.syncEnabled) {
            Text(
                text = stringResource(R.string.calendar_needs_reconnect, connection.providerDisplayName),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp)
            )
            TextButton(onClick = onReconnect, modifier = Modifier.padding(horizontal = 4.dp).heightIn(min = 48.dp)) {
                Text(stringResource(R.string.calendar_reconnect))
            }
        }
    }

    if (showDisconnectDialog) {
        AlertDialog(
            onDismissRequest = { showDisconnectDialog = false },
            title = { Text(stringResource(R.string.disconnect_calendar_title, connection.providerDisplayName)) },
            text = { Text(stringResource(R.string.disconnect_calendar_desc)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDisconnectDialog = false
                        onDisconnect()
                    }
                ) {
                    Text(stringResource(R.string.disconnect), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDisconnectDialog = false }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }
}

/** What automatic recording will do for this calendar; null while it is switched off. */
@Composable
private fun autoJoinStatusText(connection: CalendarConnection): String? {
    if (!connection.autoJoin) return null
    val start = connection.nextRecordedStart?.let { formatMeetingStart(it) }
    return if (start != null) {
        stringResource(R.string.calendar_next_meeting_recorded, start)
    } else {
        stringResource(R.string.calendar_no_upcoming_meetings)
    }
}

@Composable
private fun CalendarProviderItem(
    name: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    iconTint: Color,
    onClick: () -> Unit
) {
    MmCard(onClick = onClick, modifier = Modifier.heightIn(min = 56.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = iconTint,
                modifier = Modifier.size(24.dp)
            )

            Spacer(modifier = Modifier.width(12.dp))

            Text(
                text = name,
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f)
            )

            Icon(
                Icons.Default.Add,
                contentDescription = stringResource(R.string.connect),
                tint = MaterialTheme.colorScheme.primary
            )
        }
    }
}
