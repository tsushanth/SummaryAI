package com.kreativekoala.summaryai.ui.recordings.share

import com.kreativekoala.summaryai.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Audiotrack
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Lightbulb
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.automirrored.filled.TextSnippet
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.kreativekoala.summaryai.data.repository.MeetingsRepository
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.domain.model.Transcript
import com.kreativekoala.summaryai.ui.recordings.organize.PublicLinkSheet
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.launch

@EntryPoint
@InstallIn(SingletonComponent::class)
interface ShareExportEntryPoint {
    fun meetingsRepository(): MeetingsRepository
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareExportSheet(
    recording: Recording,
    summary: Summary?,
    transcript: Transcript?,
    onDismiss: () -> Unit,
    onError: (String) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var isGenerating by remember { mutableStateOf(false) }
    var showPublicLink by remember { mutableStateOf(false) }

    val meetingsRepository = remember(context) {
        EntryPointAccessors.fromApplication(
            context.applicationContext, ShareExportEntryPoint::class.java
        ).meetingsRepository()
    }
    val hasMeetingId = !recording.meetingId.isNullOrBlank()
    val defaultShareError = stringResource(R.string.share_error_default)

    fun run(type: ShareExporter.ExportType) {
        if (isGenerating) return
        isGenerating = true
        scope.launch {
            val liveStitched = if (
                type == ShareExporter.ExportType.LIVE_TRANSCRIPT_TEXT ||
                type == ShareExporter.ExportType.LIVE_TRANSCRIPT_PDF
            ) {
                recording.meetingId?.let { meetingsRepository.getStitchedLiveTranscript(it).getOrNull() }
            } else null

            val result = ShareExporter.share(
                context = context,
                type = type,
                recording = recording,
                summary = summary,
                transcript = transcript,
                liveTranscript = liveStitched,
            )
            isGenerating = false
            result.onFailure { e ->
                // The sheet was closed mid-export: not a failure, and nothing to say.
                if (e is kotlinx.coroutines.CancellationException) throw e
                // The exporter's own messages are IllegalStateException in the app's language. Anything else (a failed
                // write, a system error) carries raw developer text: show the plain message instead.
                onError(e.takeIf { it is IllegalStateException }?.message ?: defaultShareError)
            }
            onDismiss()
        }
    }

    if (showPublicLink) {
        PublicLinkSheet(recordingId = recording.id, onDismiss = onDismiss)
        return
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState
    ) {
        Column(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
            Text(
                text = stringResource(R.string.ui_share_or_export),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
            )
            HorizontalDivider()

            ShareRow(
                icon = Icons.Default.PictureAsPdf,
                title = stringResource(R.string.share_summary_pdf),
                enabled = summary != null && !isGenerating
            ) { run(ShareExporter.ExportType.SUMMARY_PDF) }

            ShareRow(
                icon = Icons.AutoMirrored.Filled.TextSnippet,
                title = stringResource(R.string.share_summary_text),
                enabled = summary != null && !isGenerating
            ) { run(ShareExporter.ExportType.SUMMARY_TEXT) }

            ShareRow(
                icon = Icons.Default.Description,
                title = stringResource(R.string.share_transcript_pdf),
                enabled = transcript != null && !isGenerating
            ) { run(ShareExporter.ExportType.TRANSCRIPT_PDF) }

            ShareRow(
                icon = Icons.AutoMirrored.Filled.TextSnippet,
                title = stringResource(R.string.share_transcript_text),
                enabled = transcript != null && !isGenerating
            ) { run(ShareExporter.ExportType.TRANSCRIPT_TEXT) }

            if (hasMeetingId) {
                ShareRow(
                    icon = Icons.AutoMirrored.Filled.TextSnippet,
                    title = stringResource(R.string.share_live_transcript_text),
                    enabled = !isGenerating
                ) { run(ShareExporter.ExportType.LIVE_TRANSCRIPT_TEXT) }

                ShareRow(
                    icon = Icons.Default.Description,
                    title = stringResource(R.string.share_live_transcript_pdf),
                    enabled = !isGenerating
                ) { run(ShareExporter.ExportType.LIVE_TRANSCRIPT_PDF) }
            }

            ShareRow(
                icon = Icons.Default.Link,
                title = stringResource(R.string.share_create_public_link),
                enabled = !isGenerating
            ) { showPublicLink = true }

            ShareRow(
                icon = Icons.Default.Audiotrack,
                title = stringResource(R.string.share_audio),
                enabled = recording.audioUrl != null && !isGenerating
            ) { run(ShareExporter.ExportType.AUDIO) }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
            ) {
                Icon(
                    Icons.Default.Lightbulb,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.tertiary
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    stringResource(R.string.ui_share_or_export_with_just),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }

            if (isGenerating) {
                Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }
        }
    }
}

@Composable
private fun ShareRow(
    icon: ImageVector,
    title: String,
    enabled: Boolean,
    onClick: () -> Unit
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .let { if (enabled) it.clickable(onClick = onClick) else it }
            .padding(horizontal = 16.dp, vertical = 12.dp)
    ) {
        Box(
            Modifier.size(40.dp)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant
                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f)
            )
        }
        Spacer(Modifier.width(16.dp))
        Text(
            text = title,
            style = MaterialTheme.typography.bodyLarge,
            color = if (enabled) MaterialTheme.colorScheme.onSurface
            else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f)
        )
    }
}
