package com.kreativekoala.summaryai.ui.recordings

import com.kreativekoala.summaryai.ui.components.ConfirmDeleteAudioDialog
import com.kreativekoala.summaryai.util.LocaleDates
import com.kreativekoala.summaryai.util.ServerTime
import android.util.Log
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.util.serverTitle
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import com.kreativekoala.summaryai.ui.components.MmCard
import com.kreativekoala.summaryai.ui.components.MmChip
import com.kreativekoala.summaryai.ui.components.MmEmptyState
import com.kreativekoala.summaryai.ui.components.SkeletonCardList
import com.kreativekoala.summaryai.ui.navigation.LocalTabReselection
import com.kreativekoala.summaryai.ui.recordings.organize.DateRangePickerDialog
import com.kreativekoala.summaryai.ui.recordings.organize.FolderManageSheet
import com.kreativekoala.summaryai.ui.recordings.organize.FolderTagFilterRow
import com.kreativekoala.summaryai.ui.recordings.organize.OrganizeSheet
import com.kreativekoala.summaryai.data.sample.SampleMeeting
import com.kreativekoala.summaryai.ui.recordings.organize.groupedRecordingItems
import com.kreativekoala.summaryai.ui.theme.Green50
import com.kreativekoala.summaryai.ui.theme.Orange50
import com.kreativekoala.summaryai.ui.theme.RecordingRed
import kotlinx.coroutines.launch
import java.util.*

private const val TAG = "RecordingsListScreen"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecordingsListScreen(
    viewModel: RecordingsListViewModel = hiltViewModel(),
    onRecordingClick: (String) -> Unit,
    onStartRecording: () -> Unit,
    onSearchClick: () -> Unit,
    onLiveCaptionClick: () -> Unit = {},
    // The Action Items chip opens the Todos screen; the list itself has no todos to show.
    onTodosClick: () -> Unit = {},
) {
    // Log when this composable is rendered
    LaunchedEffect(Unit) {
        Log.i(TAG, "=== RecordingsListScreen composed ===")
    }

    // Home (RatingKit-Android :update): after a new summary was seen, Play's update dialog may open here (behind the remote
    // flag); otherwise the "Update available / What's new" card, about 1.5 s after the list shows (the module waits itself).
    val whatsNewActivity = androidx.compose.ui.platform.LocalContext.current as? android.app.Activity
    LaunchedEffect(Unit) {
        (whatsNewActivity as? androidx.activity.ComponentActivity)?.let { com.kreativekoala.update.InAppUpdate.onHomeResumed(it) }
        // Fix notice card, after the other prompts; never in a session where one of them showed (the kit enforces it).
        whatsNewActivity?.let { com.kreativekoala.notices.Notices.maybeShow(it) }
        kotlinx.coroutines.delay(1_500)
        whatsNewActivity?.let {
            // "Enjoying Meeting Mind?": stays away when the WhatsNew card or the review ask showed this session.
            com.kreativekoala.summaryai.service.review.EnjoyPrompt.maybeShow(
                it, com.kreativekoala.summaryai.service.review.EnjoyPrompt.PLACEMENT_HOME
            )
        }
    }

    // Leaving home cancels this visit's pending WhatsNew card / Play prompt, so neither lands on the next screen.
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { com.kreativekoala.update.InAppUpdate.onHomeLeft() } }

    // Auto-refresh when tab becomes visible (ON_RESUME)
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                Log.i(TAG, "=== ON_RESUME: Auto-refreshing recordings ===")
                viewModel.refresh()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    val uiState by viewModel.uiState.collectAsState()
    val pendingUploads by viewModel.pendingUploads.collectAsState()
    val weeklyStats by viewModel.weeklyStats.collectAsState()
    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()
    var organizeTarget by remember { mutableStateOf<Recording?>(null) }
    var showFolderManager by remember { mutableStateOf(false) }
    var folderManagerFocusId by remember { mutableStateOf<String?>(null) }
    var showDatePicker by remember { mutableStateOf(false) }
    // Discard deletes audio that was never uploaded, so it asks first.
    var discardTarget by remember { mutableStateOf<PendingUpload?>(null) }

    // Track if we need to scroll to top after refresh
    var shouldScrollToTop by remember { mutableStateOf(false) }

    // Scroll to top when refresh completes
    LaunchedEffect(uiState.isRefreshing) {
        if (!uiState.isRefreshing && shouldScrollToTop) {
            Log.i(TAG, "Refresh completed, scrolling to top")
            listState.animateScrollToItem(0)
            shouldScrollToTop = false
        }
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
    val errorContext = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            // The folder sheet covers the snackbar: a failed create/rename/delete there must still be seen.
            if (showFolderManager) {
                viewModel.clearError()
                com.kreativekoala.summaryai.ui.components.TapFeedback.show(errorContext, it)
            } else {
                snackbarHostState.showSnackbar(it)
                viewModel.clearError()
            }
        }
    }

    // Load more when reaching end
    val shouldLoadMore = remember {
        derivedStateOf {
            val lastVisibleItem = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            val totalItems = listState.layoutInfo.totalItemsCount
            lastVisibleItem >= totalItems - 3 && !uiState.isLoading && uiState.hasMore
        }
    }

    LaunchedEffect(shouldLoadMore.value) {
        if (shouldLoadMore.value) {
            viewModel.loadMore()
        }
    }

    discardTarget?.let { target ->
        ConfirmDeleteAudioDialog(
            onDelete = {
                discardTarget = null
                viewModel.discardPendingUpload(target)
            },
            onKeep = { discardTarget = null }
        )
    }

    organizeTarget?.let { target ->
        OrganizeSheet(
            recording = target,
            onDismiss = { organizeTarget = null },
            onChanged = { viewModel.refresh() }
        )
    }

    if (showFolderManager) {
        FolderManageSheet(
            folders = uiState.folders,
            initialFolderId = folderManagerFocusId,
            onDismiss = { showFolderManager = false; folderManagerFocusId = null },
            onCreate = viewModel::createFolder,
            onRename = viewModel::renameFolder,
            onDelete = viewModel::deleteFolder,
        )
    }
    if (showDatePicker) {
        DateRangePickerDialog(
            initial = uiState.dateRange,
            onDismiss = { showDatePicker = false },
            onConfirm = { viewModel.selectDateRange(it); showDatePicker = false },
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.app_name),
                        style = MaterialTheme.typography.headlineMedium
                    )
                },
                actions = {
                    // Live Caption — deaf / HoH streaming transcript entry point
                    val liveCaptionDescription = stringResource(R.string.live_caption_entry_description)
                    IconButton(
                        onClick = onLiveCaptionClick,
                        modifier = Modifier.semantics {
                            contentDescription = liveCaptionDescription
                        },
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Mic,
                            contentDescription = null, // semantic above
                        )
                    }
                    // Refresh button with spinning animation
                    val infiniteTransition = rememberInfiniteTransition(label = "refresh")
                    val rotation by infiniteTransition.animateFloat(
                        initialValue = 0f,
                        targetValue = 360f,
                        animationSpec = infiniteRepeatable(
                            animation = tween(1000, easing = LinearEasing)
                        ),
                        label = "rotation"
                    )

                    IconButton(
                        onClick = {
                            shouldScrollToTop = true
                            viewModel.refresh()
                        }
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Refresh,
                            contentDescription = stringResource(R.string.refresh),
                            modifier = if (uiState.isRefreshing) Modifier.rotate(rotation) else Modifier
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                }
            )
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
        ) {
            // Filter chips row - iOS style
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                FilterChipIOS(
                    label = stringResource(R.string.all),
                    selected = uiState.selectedTab == RecordingsTab.ALL,
                    onClick = { viewModel.selectTab(RecordingsTab.ALL) }
                )
                FilterChipIOS(
                    label = stringResource(R.string.meetings),
                    selected = uiState.selectedTab == RecordingsTab.MEETINGS,
                    onClick = { viewModel.selectTab(RecordingsTab.MEETINGS) }
                )
                FilterChipIOS(
                    label = stringResource(R.string.todos),
                    selected = false,
                    onClick = onTodosClick
                )
                FilterChipIOS(
                    label = stringResource(R.string.favorites),
                    selected = uiState.selectedTab == RecordingsTab.FAVORITES,
                    onClick = { viewModel.selectTab(RecordingsTab.FAVORITES) }
                )
                FilterChipIOS(
                    label = stringResource(R.string.imported),
                    selected = uiState.selectedTab == RecordingsTab.IMPORTED,
                    onClick = { viewModel.selectTab(RecordingsTab.IMPORTED) }
                )
            }

            FolderTagFilterRow(
                showUnfiled = true,
                folders = uiState.folders,
                tags = uiState.tags,
                selectedFolderId = uiState.selectedFolderId,
                selectedTag = uiState.selectedTag,
                onFolder = viewModel::selectFolder,
                onTag = viewModel::selectTag,
                onManageFolders = { folderManagerFocusId = null; showFolderManager = true },
                onFolderLongPress = { folderManagerFocusId = it.id; showFolderManager = true },
                dateRangeLabel = uiState.dateRange?.label(),
                onPickDateRange = { showDatePicker = true },
                onClearDateRange = { viewModel.selectDateRange(null) },
            )

            // Search bar - iOS style
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp)
                    .clickable { onSearchClick() },
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                shape = MaterialTheme.shapes.medium
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        Icons.Default.Search,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = stringResource(R.string.search),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(modifier = Modifier.weight(1f))
                    Icon(
                        Icons.Default.History,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            weeklyStats?.let {
                WeeklyStatsCard(it, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
            }

            // Pending uploads banner — surfaces recordings that finished but failed
            // to upload, so the user can retry instead of losing them.
            if (pendingUploads.isNotEmpty()) {
                PendingUploadsBanner(
                    pending = pendingUploads,
                    onRetry = { viewModel.retryPendingUpload(it) },
                    onDiscard = { discardTarget = it }
                )
            }

            // Content with pull-to-refresh
            PullToRefreshBox(
                isRefreshing = uiState.isRefreshing,
                onRefresh = {
                    shouldScrollToTop = true
                    viewModel.refresh()
                },
                modifier = Modifier.weight(1f)
            ) {
                val emptyKind = uiState.emptyKind
                if (emptyKind == RecordingsEmptyKind.LOADING) {
                    SkeletonCardList(loadingDescription = stringResource(R.string.ui_loading))
                } else if (emptyKind == RecordingsEmptyKind.LOAD_FAILED) {
                    // "Couldn't load" is not "no recordings": say so and offer the retry (pull down works too).
                    Box(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                        MmEmptyState(
                            icon = Icons.Default.CloudOff,
                            title = stringResource(R.string.tap_recordings_load_failed),
                            message = stringResource(R.string.tap_load_failed_hint),
                            actionLabel = stringResource(R.string.retry),
                            onAction = { viewModel.refresh() }
                        )
                    }
                } else if (emptyKind != RecordingsEmptyKind.NOT_EMPTY) {
                    Box(modifier = Modifier.fillMaxSize()) {
                        EmptyRecordingsContent(
                            onStartRecording = onStartRecording,
                            // Recordings exist but the selected filter matches none
                            isFilteredEmpty = emptyKind == RecordingsEmptyKind.FILTERED_EMPTY
                        )
                    }
                } else {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)
                    ) {
                        groupedRecordingItems(uiState.recordings) { recording ->
                            RecordingCardIOS(
                                recording = recording,
                                onClick = { onRecordingClick(recording.id) },
                                onToggleFavorite = { viewModel.toggleFavorite(recording) },
                                onDelete = { viewModel.deleteRecording(recording) },
                                onOrganize = { organizeTarget = recording }
                            )
                        }

                        // Loading indicator at bottom
                        if (uiState.isLoading && uiState.recordings.isNotEmpty()) {
                            item {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(16.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    CircularProgressIndicator(modifier = Modifier.size(24.dp))
                                }
                            }
                        }
                    }
                }
            }

            // Bottom "New Summary" button - iOS style
            Button(
                onClick = onStartRecording,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp)
                    .height(52.dp),
                shape = MaterialTheme.shapes.extraLarge,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary
                )
            ) {
                Text(
                    text = stringResource(R.string.new_summary),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun FilterChipIOS(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    MmChip(label = label, selected = selected, onClick = onClick)
}

@Composable
private fun RecordingCardIOS(
    recording: Recording,
    onClick: () -> Unit,
    onToggleFavorite: () -> Unit,
    onDelete: () -> Unit,
    onOrganize: () -> Unit = {}
) {
    var showMenu by remember { mutableStateOf(false) }
    var showDeleteConfirmation by remember { mutableStateOf(false) }

    MmCard(
        onClick = onClick,
        modifier = Modifier.padding(vertical = 4.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Status circle: the tint over a low-alpha wash of itself reads correctly in light and dark
            val statusColor = when (recording.status) {
                RecordingStatus.COMPLETED -> Color(0xFF4CAF50)
                RecordingStatus.FAILED -> RecordingRed
                else -> Orange50
            }
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(statusColor.copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Check,
                    contentDescription = null,
                    modifier = Modifier.size(24.dp),
                    tint = statusColor
                )
            }

            Spacer(modifier = Modifier.width(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = serverTitle(recording.title),
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (recording.isFavorite) {
                        Spacer(modifier = Modifier.width(4.dp))
                        Icon(
                            imageVector = Icons.Default.Favorite,
                            contentDescription = stringResource(R.string.favorite),
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.error
                        )
                    }
                }

                Text(
                    text = "${formatDateIOS(recording.createdAt)}  •  ${recording.formattedDuration}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            // More options menu
            Box {
                IconButton(
                    onClick = { showMenu = true },
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Default.MoreVert,
                        contentDescription = stringResource(R.string.more_options),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }

                val isSample = SampleMeeting.isSample(recording.id)
                DropdownMenu(
                    expanded = showMenu,
                    onDismissRequest = { showMenu = false }
                ) {
                    // The bundled sample is local-only: favorites and folders would call the server for a record it lacks.
                    if (!isSample) DropdownMenuItem(
                        text = {
                            Text(if (recording.isFavorite) stringResource(R.string.remove_from_favorites) else stringResource(R.string.add_to_favorites))
                        },
                        onClick = {
                            onToggleFavorite()
                            showMenu = false
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = if (recording.isFavorite) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                                contentDescription = null,
                                tint = if (recording.isFavorite) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
                            )
                        }
                    )
                    if (!isSample) DropdownMenuItem(
                        text = { Text(stringResource(R.string.ui_folder_and_tags)) },
                        onClick = {
                            showMenu = false
                            onOrganize()
                        },
                        leadingIcon = {
                            Icon(imageVector = Icons.Default.FolderOpen, contentDescription = null)
                        }
                    )
                    DropdownMenuItem(
                        text = {
                            Text(stringResource(R.string.delete), color = RecordingRed)
                        },
                        onClick = {
                            showMenu = false
                            showDeleteConfirmation = true
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Delete,
                                contentDescription = null,
                                tint = RecordingRed
                            )
                        }
                    )
                }
            }

            Spacer(modifier = Modifier.width(8.dp))
        }
    }

    // Delete confirmation dialog
    if (showDeleteConfirmation) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirmation = false },
            title = { Text(stringResource(R.string.delete_recording)) },
            text = { Text(stringResource(R.string.delete_recording_confirm, serverTitle(recording.title))) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirmation = false
                        onDelete()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = RecordingRed)
                ) {
                    Text(stringResource(R.string.delete))
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirmation = false }) {
                    Text(stringResource(R.string.cancel))
                }
            }
        )
    }
}

@Composable
private fun EmptyRecordingsContent(onStartRecording: () -> Unit, isFilteredEmpty: Boolean = false) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        MmEmptyState(
            icon = Icons.Default.Mic,
            title = stringResource(if (isFilteredEmpty) R.string.no_recordings_in_filter else R.string.no_recordings),
            message = stringResource(if (isFilteredEmpty) R.string.no_recordings_in_filter_subtitle else R.string.no_recordings_subtitle),
            actionLabel = if (isFilteredEmpty) null else stringResource(R.string.start_recording),
            onAction = if (isFilteredEmpty) null else onStartRecording
        )
    }
}

@Composable
private fun RecordingCard(
    recording: Recording,
    onClick: () -> Unit
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = serverTitle(recording.title),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )

                Spacer(modifier = Modifier.width(8.dp))

                StatusBadge(status = recording.status)
            }

            Spacer(modifier = Modifier.height(8.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = recording.formattedDuration,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )

                Text(
                    text = formatDate(recording.createdAt),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

@Composable
private fun StatusBadge(status: RecordingStatus) {
    val (color, text) = when (status) {
        RecordingStatus.COMPLETED -> Green50 to stringResource(R.string.completed)
        RecordingStatus.FAILED -> RecordingRed to stringResource(R.string.failed)
        else -> Orange50 to stringResource(status.labelRes)
    }

    Surface(
        color = color.copy(alpha = 0.2f),
        shape = MaterialTheme.shapes.small
    ) {
        Text(
            text = text,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            color = color
        )
    }
}

internal fun formatDate(dateString: String): String =
    ServerTime.date(dateString)?.let { LocaleDates.dateMedium(it) } ?: dateString

internal fun formatDateIOS(dateString: String): String =
    ServerTime.date(dateString)?.let { LocaleDates.monthDay(it) } ?: dateString

@Composable
private fun PendingUploadsBanner(
    pending: List<PendingUpload>,
    onRetry: (PendingUpload) -> Unit,
    onDiscard: (PendingUpload) -> Unit
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.errorContainer
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                text = pluralStringResource(R.plurals.recordings_not_uploaded_banner, pending.size, pending.size),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onErrorContainer
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = stringResource(R.string.ui_tap_retry_to_upload_they),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer
            )
            Spacer(modifier = Modifier.height(8.dp))
            pending.forEach { item ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = item.title,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                        Text(
                            text = "${formatPendingDuration(item.durationSeconds)} • ${item.file.length() / 1024 / 1024} MB",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                    }
                    TextButton(onClick = { onDiscard(item) }) {
                        Text(stringResource(R.string.ui_discard))
                    }
                    TextButton(onClick = { onRetry(item) }) {
                        Text(stringResource(R.string.retry))
                    }
                }
            }
        }
    }
}

@Composable
private fun formatPendingDuration(seconds: Int): String {
    if (seconds <= 0) return "\u2014"
    val h = seconds / 3600
    val m = (seconds % 3600) / 60
    val s = seconds % 60
    return if (h > 0) stringResource(R.string.recordings_duration_hms, h, m)
    else if (m > 0) stringResource(R.string.recordings_duration_ms, m, s)
    else stringResource(R.string.recordings_duration_s, s)
}
