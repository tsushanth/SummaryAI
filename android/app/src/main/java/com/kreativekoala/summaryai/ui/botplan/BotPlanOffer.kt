package com.kreativekoala.summaryai.ui.botplan

import android.app.Activity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.data.api.BotAllowance
import com.kreativekoala.summaryai.data.repository.formatBotCapResetDate
import com.kreativekoala.summaryai.service.WinbackOffer
import com.kreativekoala.summaryai.ui.components.MmCard
import java.util.Locale

/** Everything the Join Meeting screen shows about the bot plan. Nothing at all until the month's bot time is used up. */
@Composable
fun BotPlanSection(viewModel: BotPlanViewModel) {
    val state by viewModel.uiState.collectAsState()
    val activity = LocalContext.current as? Activity
    val allowance = state.allowance

    if (state.showUsedUp && allowance != null) {
        BotTimeUsedCard(allowance, onMore = if (state.canOffer) viewModel::openOffer else null)
    }
    if (state.showOffer && allowance != null) {
        state.price?.let { price ->
            BotPlanOfferDialog(
                allowance = allowance,
                price = price,
                usedUp = allowance.usedUp,
                trial = state.trial,
                busy = state.busy,
                onBuy = { activity?.let(viewModel::buy) },
                onDismiss = viewModel::closeOffer,
            )
        }
    }
    state.notice?.let { notice ->
        AlertDialog(
            onDismissRequest = viewModel::clearNotice,
            text = { Text(noticeText(notice, allowance)) },
            confirmButton = { TextButton(onClick = viewModel::clearNotice) { Text(stringResource(android.R.string.ok)) } },
        )
    }
}

@Composable
private fun usedUpText(allowance: BotAllowance): String =
    formatBotCapResetDate(allowance.resetsAt, Locale.getDefault())
        ?.let { stringResource(R.string.error_bot_cap_reached, it) }
        ?: stringResource(R.string.error_bot_cap_reached_no_date)

@Composable
private fun noticeText(notice: BotPlanNotice, allowance: BotAllowance?): String = when (notice) {
    BotPlanNotice.ACTIVE -> stringResource(R.string.bot_plan_active, allowance?.remainingMinutes ?: 0)
    BotPlanNotice.PENDING -> stringResource(R.string.bot_plan_pending)
    BotPlanNotice.STORE_ERROR -> stringResource(R.string.bot_plan_store_error)
    BotPlanNotice.NOT_CONFIRMED -> stringResource(R.string.bot_plan_not_confirmed)
    BotPlanNotice.OTHER_ACCOUNT -> stringResource(R.string.bot_plan_other_account)
}

/** [onMore] is null for people who already have the plan, and where it cannot be bought. */
@Composable
internal fun BotTimeUsedCard(allowance: BotAllowance, onMore: (() -> Unit)?) {
    MmCard(modifier = Modifier.padding(bottom = 24.dp)) {
        Text(
            text = usedUpText(allowance),
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = if (onMore == null) 16.dp else 0.dp)
        )
        if (onMore != null) {
            TextButton(onClick = onMore, modifier = Modifier.padding(horizontal = 4.dp)) {
                Text(stringResource(R.string.bot_plan_title))
            }
        }
    }
}

@Composable
internal fun BotPlanOfferDialog(
    allowance: BotAllowance,
    price: String,
    busy: Boolean,
    onBuy: () -> Unit,
    onDismiss: () -> Unit,
    trial: WinbackOffer.Terms? = null,
    /** False when opened from the 80% notification, before the limit: the used-up line is left out. */
    usedUp: Boolean = true,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(if (trial != null) stringResource(R.string.winback_title, trial.trialDays) else stringResource(R.string.bot_plan_title))
        },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (usedUp) Text(usedUpText(allowance))
                Text(stringResource(R.string.bot_plan_includes, allowance.planMinutes, allowance.freeMinutes))
                Text(stringResource(R.string.bot_plan_still_free))
                // The win-back terms: the free days, the price after them, that the card is charged unless cancelled, how to cancel.
                if (trial != null) {
                    Text(stringResource(R.string.winback_terms, trial.trialDays, trial.price), style = MaterialTheme.typography.bodySmall)
                } else {
                    Text(stringResource(R.string.bot_plan_terms, price), style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onBuy, enabled = !busy) {
                Text(if (trial != null) stringResource(R.string.winback_start, trial.trialDays) else stringResource(R.string.bot_plan_buy, price))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.bot_plan_not_now)) }
        },
    )
}
