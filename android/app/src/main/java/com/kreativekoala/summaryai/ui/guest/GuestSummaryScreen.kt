package com.kreativekoala.summaryai.ui.guest

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.domain.model.Summary

/**
 * Guest first summary (2026-12-27). Opened from "Get summary" on the Record screen when there is no account.
 * [onSignUp] opens the existing sign-up screen (it replaces this one); [onRecordAgain] goes back to Record.
 */
@Composable
fun GuestSummaryScreen(
    onSignUp: () -> Unit,
    onRecordAgain: () -> Unit,
    viewModel: GuestSummaryViewModel = hiltViewModel(),
) {
    val step by viewModel.step.collectAsState()
    LaunchedEffect(step) { if (step is GuestStep.SignUp) onSignUp() }
    BackHandler { onRecordAgain() }

    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .systemBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = if (step is GuestStep.Ready) Arrangement.Top else Arrangement.Center,
        ) {
            when (val s = step) {
                GuestStep.Checking, GuestStep.SignUp -> CircularProgressIndicator()
                GuestStep.Notice -> Notice(onAccept = viewModel::accept, onDecline = viewModel::declined)
                is GuestStep.Uploading -> Busy(stringResource(R.string.uploading), s.progress)
                GuestStep.Processing -> Busy(stringResource(R.string.guest_making_summary), null)
                is GuestStep.Ready -> Ready(s.summary, onKeep = viewModel::keepTapped)
                is GuestStep.TooShort -> Message(
                    title = stringResource(R.string.guest_too_short_title),
                    line = stringResource(R.string.guest_too_short_line, s.minSeconds),
                    primary = stringResource(R.string.recording_check_record_again),
                    onPrimary = { viewModel.recordAgainTapped(); onRecordAgain() },
                )
                is GuestStep.NoSummary -> Message(
                    title = stringResource(if (s.reason == "no_speech") R.string.recording_check_silent_title else R.string.guest_too_short_title),
                    line = if (s.reason == "no_speech") stringResource(R.string.summary_no_speech)
                        else stringResource(R.string.guest_too_short_line, GuestSummaryViewModel.MIN_SECONDS),
                    primary = stringResource(R.string.recording_check_record_again),
                    onPrimary = { viewModel.recordAgainTapped(); onRecordAgain() },
                )
                GuestStep.Failed -> Message(
                    title = null,
                    line = stringResource(R.string.guest_failed_line),
                    primary = stringResource(R.string.guest_try_again),
                    onPrimary = viewModel::retry,
                    secondary = stringResource(R.string.guest_sign_up_instead),
                    onSecondary = viewModel::declined,
                )
            }
        }
    }
}

@Composable
private fun Notice(onAccept: () -> Unit, onDecline: () -> Unit) {
    Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
    Spacer(Modifier.height(16.dp))
    Text(stringResource(R.string.guest_notice_title), style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
    Spacer(Modifier.height(12.dp))
    Text(
        stringResource(R.string.guest_notice_body),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
    Spacer(Modifier.height(32.dp))
    Button(onClick = onAccept, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) {
        Text(stringResource(R.string.guest_notice_accept))
    }
    Spacer(Modifier.height(8.dp))
    TextButton(onClick = onDecline, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(stringResource(R.string.guest_sign_up_instead))
    }
}

@Composable
private fun Busy(label: String, progress: Float?) {
    if (progress != null && progress > 0f) {
        LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
    } else {
        CircularProgressIndicator()
    }
    Spacer(Modifier.height(16.dp))
    Text(label, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
}

@Composable
private fun Ready(summary: Summary, onKeep: () -> Unit) {
    Text(
        stringResource(R.string.guest_summary_title),
        style = MaterialTheme.typography.headlineSmall,
        modifier = Modifier.fillMaxWidth(),
    )
    Spacer(Modifier.height(12.dp))
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Text(summary.shortSummary, style = MaterialTheme.typography.bodyLarge)
            if (summary.keyPoints.isNotEmpty()) {
                Spacer(Modifier.height(16.dp))
                Text(stringResource(R.string.share_export_heading_key_points), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                summary.keyPoints.forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 4.dp)) }
            }
            if (summary.actionItems.isNotEmpty()) {
                Spacer(Modifier.height(16.dp))
                Text(stringResource(R.string.action_items), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                summary.actionItems.forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 4.dp)) }
            }
        }
    }
    Spacer(Modifier.height(24.dp))
    Button(onClick = onKeep, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) {
        Text(stringResource(R.string.guest_keep_button))
    }
    Spacer(Modifier.height(8.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Default.Timer, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(6.dp))
        Text(stringResource(R.string.guest_keep_line), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun Message(
    title: String?,
    line: String,
    primary: String,
    onPrimary: () -> Unit,
    secondary: String? = null,
    onSecondary: () -> Unit = {},
) {
    title?.let {
        Text(it, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.height(12.dp))
    }
    Text(line, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    Spacer(Modifier.height(32.dp))
    Button(onClick = onPrimary, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text(primary) }
    secondary?.let {
        Spacer(Modifier.height(8.dp))
        TextButton(onClick = onSecondary, modifier = Modifier.heightIn(min = 48.dp)) { Text(it) }
    }
}
