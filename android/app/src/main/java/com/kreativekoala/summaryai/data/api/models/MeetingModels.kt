package com.kreativekoala.summaryai.data.api.models

import com.google.gson.annotations.SerializedName

// MARK: - Meeting Status
enum class MeetingStatus {
    @SerializedName("scheduled") SCHEDULED,
    @SerializedName("in_progress") IN_PROGRESS,
    @SerializedName("completed") COMPLETED,
    @SerializedName("cancelled") CANCELLED
}

// MARK: - Bot Status
enum class BotStatus {
    @SerializedName("waiting") WAITING,
    @SerializedName("joining") JOINING,
    @SerializedName("in_call") IN_CALL,
    @SerializedName("recording") RECORDING,
    @SerializedName("done") DONE,
    @SerializedName("error") ERROR
}

// MARK: - Meeting
data class MeetingDto(
    val id: String,
    val title: String? = null,
    val platform: String? = null,
    val source: String? = null,
    @SerializedName("scheduled_start") val scheduledStart: String? = null,
    @SerializedName("scheduled_end") val scheduledEnd: String? = null,
    @SerializedName("auto_join") val autoJoin: Boolean? = null,
    val status: String,
    @SerializedName("recording_id") val recordingId: String? = null,
    @SerializedName("join_url") val joinUrl: String? = null,
    /** Language the bot transcribes in ("auto" or a primary subtag). Absent on older backends. */
    @SerializedName("transcription_language") val transcriptionLanguage: String? = null
)

// MARK: - Calendar Connection
data class CalendarConnectionDto(
    val id: String,
    val provider: String,
    @SerializedName("provider_email") val providerEmail: String?,
    @SerializedName("sync_enabled") val syncEnabled: Boolean,
    @SerializedName("last_synced_at") val lastSyncedAt: String?,
    @SerializedName("created_at") val createdAt: String,
    /** The meeting bot joins this calendar's online meetings by itself. Absent (false) on older servers. */
    @SerializedName("auto_join") val autoJoin: Boolean? = null,
    @SerializedName("next_recorded_meeting") val nextRecordedMeeting: NextRecordedMeetingDto? = null,
    @SerializedName("upcoming_meetings") val upcomingMeetings: Int? = null
)

data class NextRecordedMeetingDto(
    val id: String,
    @SerializedName("scheduled_start") val scheduledStart: String,
    val platform: String? = null
)

data class CalendarAutoJoinRequest(@SerializedName("auto_join") val autoJoin: Boolean)

data class CalendarConnectionUpdateResponse(val connection: CalendarConnectionDto)

// MARK: - API Requests

data class JoinMeetingRequest(
    @SerializedName("join_url") val joinUrl: String,
    @SerializedName("bot_name") val botName: String? = null,
    /** Omitted (null) for Auto-detect so older backends see the same body as before. */
    @SerializedName("transcription_language") val transcriptionLanguage: String? = null
)

data class ScheduleMeetingBotRequest(
    @SerializedName("meeting_id") val meetingId: String,
    @SerializedName("auto_join") val autoJoin: Boolean = true,
    @SerializedName("transcription_language") val transcriptionLanguage: String? = null
)

data class UpdateMeetingRequest(
    @SerializedName("auto_join") val autoJoin: Boolean? = null,
    val title: String? = null,
    @SerializedName("transcription_language") val transcriptionLanguage: String? = null
)

/** POST /api/meetings/:id/live-language. 409 means this meeting cannot switch language while live. */
data class LiveLanguageRequest(
    val language: String
)

/** PUT /api/meetings/transcription-languages/default */
data class DefaultLanguageRequest(
    val language: String
)

// MARK: - API Responses

/** GET /api/meetings/transcription-languages */
data class TranscriptionLanguagesResponse(
    val auto: String? = null,
    @SerializedName("default_language") val defaultLanguage: String? = null,
    val languages: List<TranscriptionLanguageDto>? = null,
    val live: LiveCapabilitiesDto? = null
)

data class TranscriptionLanguageDto(
    val code: String,
    val name: String? = null,
    val native: String? = null
)

data class LiveCapabilitiesDto(
    val provider: String? = null,
    @SerializedName("can_change_during_meeting") val canChangeDuringMeeting: Boolean? = null,
    @SerializedName("english_only_low_latency") val englishOnlyLowLatency: Boolean? = null,
    @SerializedName("non_english_live_delay_minutes") val nonEnglishLiveDelayMinutes: String? = null,
    @SerializedName("auto_live_behaviour") val autoLiveBehaviour: String? = null
)

/** GET /api/meetings/:id (flat body, unlike the list/PATCH responses). Only the language fields are read. */
data class MeetingDetailDto(
    val id: String? = null,
    @SerializedName("transcription_language") val transcriptionLanguage: String? = null,
    @SerializedName("live_language") val liveLanguage: LiveLanguageDto? = null,
    @SerializedName("bot_state") val botState: BotStateDto? = null
)

/**
 * What the meeting bot is doing: joining, waiting_room, in_call, recording, ended or failed (with a reason [code]).
 */
data class BotStateDto(
    @SerializedName("state") val state: String? = null,
    @SerializedName("code") val code: String? = null,
    @SerializedName("joined") val joined: Boolean? = null
)

/**
 * What the live transcript is doing now. [reason] is "not_live" or "provider_fixed" when [canChange] is false.
 */
data class LiveLanguageDto(
    val language: String? = null,
    @SerializedName("can_change") val canChange: Boolean? = null,
    val reason: String? = null,
    val provider: String? = null
)

data class ListMeetingsResponse(
    val items: List<MeetingDto>,
    val total: Int
)

data class MeetingResponse(
    val meeting: MeetingDto
)

data class JoinMeetingResponse(
    val meeting: MeetingDto,
    @SerializedName("bot_id") val botId: String?,
    @SerializedName("recording_id") val recordingId: String?
)

data class CalendarConnectionsResponse(
    val connections: List<CalendarConnectionDto>
)

data class CalendarAuthUrlResponse(
    @SerializedName("auth_url") val url: String
)

// MARK: - Live Transcript

data class LiveTranscriptSegmentDto(
    val id: String,
    @SerializedName("meeting_id") val meetingId: String,
    @SerializedName("segment_text") val segmentText: String,
    @SerializedName("speaker_id") val speakerId: String?,
    @SerializedName("speaker_name") val speakerName: String?,
    @SerializedName("is_host") val isHost: Boolean,
    @SerializedName("start_timestamp") val startTimestamp: Double,
    @SerializedName("end_timestamp") val endTimestamp: Double,
    @SerializedName("is_partial") val isPartial: Boolean,
    @SerializedName("created_at") val createdAt: String
)

data class LiveTranscriptResponse(
    val segments: List<LiveTranscriptSegmentDto>,
    @SerializedName("has_more") val hasMore: Boolean
)

data class StitchedTranscriptSegmentDto(
    val id: String,
    @SerializedName("speaker_label") val speakerLabel: String,
    @SerializedName("speaker_index") val speakerIndex: Int,
    val text: String,
    @SerializedName("start_time") val startTime: Double,
    @SerializedName("end_time") val endTime: Double,
    val confidence: Double
)

data class StitchedLiveTranscriptResponse(
    @SerializedName("full_text") val fullText: String,
    val segments: List<StitchedTranscriptSegmentDto>,
    @SerializedName("word_count") val wordCount: Int,
    @SerializedName("speaker_count") val speakerCount: Int,
    @SerializedName("duration_seconds") val durationSeconds: Int,
    val source: String
)
