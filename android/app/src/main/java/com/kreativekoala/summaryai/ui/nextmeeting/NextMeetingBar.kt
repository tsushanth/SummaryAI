package com.kreativekoala.summaryai.ui.nextmeeting

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.domain.model.Meeting
import com.kreativekoala.summaryai.ui.meetings.meetingTimeText

/** Pinned under the summary, so it never covers it. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NextMeetingBar(
    offer: NextMeetingOffer,
    busy: Boolean,
    onRecord: () -> Unit,
    onConnectCalendar: () -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(tonalElevation = 3.dp, modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Text(stringResource(R.string.next_meeting_title), style = MaterialTheme.typography.titleSmall)
            when (offer) {
                is NextMeetingOffer.Record -> {
                    Text(
                        stringResource(R.string.next_meeting_body, meetingTime(offer.meeting)),
                        style = MaterialTheme.typography.bodyMedium
                    )
                    if (offer.minutesLeft != null && offer.minutesLimit != null) {
                        Text(
                            stringResource(R.string.next_meeting_minutes, offer.minutesLeft, offer.minutesLimit),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                NextMeetingOffer.ConnectCalendar ->
                    Text(stringResource(R.string.next_meeting_connect_body), style = MaterialTheme.typography.bodyMedium)
            }
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)
            ) {
                TextButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.bot_plan_not_now)) }
                if (offer is NextMeetingOffer.Record) {
                    Button(onClick = onRecord, enabled = !busy) { Text(stringResource(R.string.next_meeting_accept)) }
                } else {
                    Button(onClick = onConnectCalendar) { Text(stringResource(R.string.connect_calendar)) }
                }
            }
        }
    }
}

internal fun meetingTime(meeting: Meeting): String = meetingTimeText(meeting.startTime.orEmpty(), meeting.endTime)
