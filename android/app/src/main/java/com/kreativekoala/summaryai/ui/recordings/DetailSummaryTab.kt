package com.kreativekoala.summaryai.ui.recordings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Checklist
import androidx.compose.material.icons.automirrored.filled.Notes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.ui.components.MmCard
import com.kreativekoala.summaryai.ui.components.MmEmptyState
import com.kreativekoala.summaryai.ui.components.MmSectionHeader
import com.kreativekoala.summaryai.ui.recordings.share.applyingSpeakerNames

@Composable
internal fun SummaryTab(
    summary: Summary?,
    hasNoSpeech: Boolean = false,
    speakerNames: Map<String, String>? = null,
    analytics: com.kreativekoala.summaryai.data.api.models.MeetingAnalyticsDto? = null,
    headerContent: (@Composable () -> Unit)? = null,
    actionItemsFooter: (@Composable () -> Unit)? = null
) {
    if (summary == null) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            MmEmptyState(
                icon = Icons.Default.AutoAwesome,
                title = stringResource(if (hasNoSpeech) R.string.summary_no_speech else R.string.summary_not_available),
                // No speech heard: say what to do next, never leave a dead end (2026-12-30, four first recordings ended here).
                message = if (hasNoSpeech) stringResource(R.string.summary_no_speech_next) else null
            )
        }
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        // Overview first: it is what people read before anything else
        if (summary.hasKeyPoints) {
            MmCard {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MmSectionHeader(
                        title = stringResource(R.string.overview),
                        icon = Icons.Default.AutoAwesome
                    )
                    // Selectable so people can long-press to copy a single point
                    SelectionContainer {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            summary.keyPoints.forEach { point ->
                                Row(verticalAlignment = Alignment.Top) {
                                    Box(
                                        modifier = Modifier
                                            .padding(top = 8.dp, end = 10.dp)
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(MaterialTheme.colorScheme.primary)
                                    )
                                    Text(
                                        text = point.applyingSpeakerNames(speakerNames),
                                        style = MaterialTheme.typography.bodyMedium
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (summary.hasActionItems) {
            MmCard {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MmSectionHeader(title = stringResource(R.string.ui_action_items), icon = Icons.Default.Checklist)
                    // Only the items are selectable; the footer stays outside so its buttons keep their taps
                    SelectionContainer {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            summary.actionItems.forEach { item ->
                                Row(verticalAlignment = Alignment.Top) {
                                    // Neutral marker: a filled check reads as "completed", which these are not
                                    Box(
                                        modifier = Modifier.size(22.dp),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(10.dp)
                                                .border(1.5.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape)
                                        )
                                    }
                                    Spacer(modifier = Modifier.width(12.dp))
                                    Text(
                                        text = item.applyingSpeakerNames(speakerNames),
                                        style = MaterialTheme.typography.bodyMedium
                                    )
                                }
                            }
                        }
                    }
                    actionItemsFooter?.invoke()
                }
            }
        }

        val shortText = summary.shortSummary?.takeIf { it.isNotBlank() }
        val detailedText = summary.detailedSummary?.takeIf { it.isNotBlank() }
        if (shortText != null || detailedText != null) {
            val text = (shortText ?: detailedText!!).applyingSpeakerNames(speakerNames)
            MmCard {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MmSectionHeader(title = stringResource(R.string.summary), icon = Icons.AutoMirrored.Filled.Notes)
                    SelectionContainer {
                        Text(text = text, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
        if (shortText != null && detailedText != null && detailedText != shortText) {
            MmCard {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MmSectionHeader(
                        title = stringResource(R.string.ui_detailed_summary),
                        icon = Icons.Default.AutoAwesome
                    )
                    SelectionContainer {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            detailedText.applyingSpeakerNames(speakerNames).split(Regex("\n{2,}")).forEach { para ->
                                Text(text = para.trim(), style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }
            }
        }
        // The summary comes first; analytics and style controls are secondary
        if (analytics != null && !hasNoSpeech) {
            TalkTimeCard(analytics)
        }
        if (!hasNoSpeech) headerContent?.invoke()
    }
}
