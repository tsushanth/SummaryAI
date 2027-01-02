// Recording types
export type RecordingStatus =
  | 'pending'
  | 'uploading'
  | 'uploaded'
  | 'transcribing'
  | 'transcribed'
  | 'summarizing'
  | 'completed'
  | 'failed';

export type RecordingType =
  | 'general'
  | 'meeting'
  | 'lecture'
  | 'interview'
  | 'voice_memo'
  | 'imported';

export interface Recording {
  id: string;
  user_id: string;
  title: string;
  duration_seconds: number | null;
  file_size_bytes: number | null;
  file_path: string | null;
  status: RecordingStatus;
  error_message: string | null;
  /** Machine code: TOO_SHORT / NO_SPEECH on a completed recording without a summary, FAILED_UPLOAD on an abandoned upload. */
  error_code?: string | null;
  speaker_count: number | null;
  word_count: number | null;
  language: string | null;
  tags: string[];
  is_favorite: boolean;
  folder_id?: string | null;
  recording_type: RecordingType;
  created_at: string;
  updated_at: string;
  processed_at: string | null;
  summary_template?: string | null;
  /** Linked meeting (live-transcript source); present on recordings made from meetings */
  meeting_id?: string | null;
  /** Set once to-dos were made from the action items (automatically or by the button, backend v97+). */
  action_item_todos_at?: string | null;
}

export interface TranscriptSegment {
  segment_id: string;
  speaker_label: string;
  speaker_index: number;
  text: string;
  start_time: number;
  end_time: number;
  confidence: number;
}

export interface Transcript {
  id: string;
  recording_id: string;
  full_text: string;
  segments: TranscriptSegment[];
  word_count: number;
  speaker_count: number;
  language: string;
  created_at: string;
  /** Maps speaker_index (as string) to custom speaker name */
  speaker_names?: Record<string, string>;
}

export interface ActionItem {
  /** The backend sends the action as `task` and `title`; `text` only exists on older payloads. */
  text?: string;
  task?: string;
  title?: string;
  assignee: string | null;
  due_date: string | null;
  priority: 'high' | 'medium' | 'low';
}

export interface Summary {
  id: string;
  recording_id: string;
  summary: string;
  /** Not returned by the backend today; Android reads it from older payloads, so web does too. */
  detailed_summary?: string | null;
  key_points: string[];
  action_items: ActionItem[];
  topics: string[];
  created_at: string;
}

// Todo types
export type TodoPriority = 'low' | 'medium' | 'high';
export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface Todo {
  id: string;
  user_id: string;
  recording_id: string | null;
  title: string;
  description: string | null;
  status: TodoStatus;
  is_completed: boolean;
  priority: TodoPriority;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  assignee?: string | null;
}

// Q&A types
export interface Citation {
  segment_id: string | null;
  timestamp: number;
  text: string;
  relevance_score: number | null;
}

export interface QAItem {
  id: string;
  recording_id: string;
  user_id: string;
  question: string;
  answer: string;
  citations: Citation[];
  confidence: number | null;
  created_at: string;
}

// API Response types
export interface CreateRecordingRequest {
  title: string;
  file_name: string;
  content_type: string;
  file_size: number;
  /** Measured length in whole seconds (recorder clock or audio metadata); omitted when unknown. */
  duration_seconds?: number;
  recording_type?: RecordingType;
  /** Language code for the summary (see lib/outputLanguages.ts); omit to follow the recording's language. */
  output_language?: string;
  /** This browser's own id for the recording: the same on every attempt, so a retry keeps one row. */
  client_recording_id?: string;
}

export interface CreateRecordingResponse {
  recording: Recording;
  /** The server already has the audio from an earlier attempt: skip the upload, then complete. */
  already_uploaded: boolean;
  upload_info: {
    url: string;
    method: string;
    headers: Record<string, string>;
  };
}

export interface ListRecordingsResponse {
  recordings: Recording[];
  meta: {
    page: number;
    per_page: number;
    total: number;
    total_pages: number;
  };
}

export interface GetRecordingResponse {
  recording: Recording;
  transcript?: Transcript;
  summary?: Summary;
  audio_url?: string;
  /** Additive fields from the backend; absent on older deployments (the UI then falls back to recording.error_code). */
  summary_status?: string;
  summary_message?: string | null;
  summary_min_seconds?: number;
}

export interface ListTodosResponse {
  todos: Todo[];
  meta: {
    page: number;
    per_page: number;
    total: number;
    total_pages: number;
  };
}

export interface CreateTodoRequest {
  title: string;
  description?: string;
  priority?: TodoPriority;
  due_date?: string;
  recording_id?: string;
  assignee?: string;
}

export interface UpdateTodoRequest {
  title?: string;
  description?: string;
  status?: TodoStatus;
  priority?: TodoPriority;
  due_date?: string | null;
  /** Empty string clears the assignee on the server. */
  assignee?: string | null;
}

export interface AskQuestionRequest {
  question: string;
  include_context?: boolean;
}

export interface AskQuestionResponse {
  qa: QAItem;
}

export interface ListQuestionsResponse {
  questions: QAItem[];
  meta: {
    page: number;
    per_page: number;
    total: number;
  };
}

// Calendar types
export type CalendarProvider = 'google' | 'microsoft';

export interface CalendarConnection {
  id: string;
  user_id: string;
  provider: CalendarProvider;
  provider_email: string;
  sync_enabled: boolean;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
  /** The note-taker joins every upcoming video meeting from this calendar (on for a new connection). */
  auto_join?: boolean;
  /** The soonest meeting from this calendar the note-taker will join. */
  next_recorded_meeting?: { id: string; scheduled_start: string; platform: string } | null;
  /** Upcoming video meetings imported from this calendar (next 14 days). */
  upcoming_meetings?: number;
}

export interface ListCalendarConnectionsResponse {
  connections: CalendarConnection[];
}

export interface ConnectCalendarResponse {
  auth_url: string;
}

export interface SyncCalendarsResponse {
  synced_count: number;
  connections: CalendarConnection[];
}

// Meeting types
export type MeetingPlatform = 'zoom' | 'google_meet' | 'teams' | 'webex' | 'other';
export type MeetingStatus =
  | 'scheduled'
  | 'bot_queued'
  | 'bot_joining'
  | 'bot_in_meeting'
  | 'bot_left'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type MeetingSource = 'calendar' | 'manual';

export interface Meeting {
  id: string;
  user_id: string;
  calendar_event_id: string | null;
  title: string;
  platform: MeetingPlatform;
  join_url: string;
  scheduled_start: string;
  scheduled_end: string | null;
  auto_join: boolean;
  status: MeetingStatus;
  recording_id: string | null;
  source: MeetingSource;
  bot_id: string | null;
  /** Why the meeting failed (status 'failed'). Returned by GET /api/meetings and /api/meetings/:id. */
  error_message?: string | null;
  created_at: string;
  updated_at: string;
  /** 'auto' or a language code. Returned by GET /api/meetings/:id. */
  transcription_language?: string;
  /** Returned by GET /api/meetings/:id: what the live transcript is doing and whether its language can be changed now. */
  live_language?: LiveLanguageState;
  /** Returned by GET /api/meetings/:id: what the meeting bot is doing. */
  bot_state?: { state: 'joining' | 'waiting_room' | 'in_call' | 'recording' | 'ended' | 'failed'; code: string | null; joined: boolean } | null;
}

export interface LiveLanguageState {
  language: string;
  can_change: boolean;
  reason: 'not_live' | 'provider_fixed' | null;
  provider: string;
}

export interface TranscriptionLanguagesResponse {
  auto: 'auto';
  default_language: string;
  languages: { code: string; name: string; native: string }[];
  live: {
    provider: 'recall' | 'soniox';
    can_change_during_meeting: boolean;
    english_only_low_latency: boolean;
    non_english_live_delay_minutes: string | null;
    auto_live_behaviour: 'english_low_latency' | 'detect_delayed' | 'detect';
  };
}

export interface LiveLanguageResponse {
  ok: boolean;
  language: string;
  /** False = saved for the final transcript but the live transcript could not be switched. */
  live_applied: boolean;
  live_state?: 'applied' | 'queued';
  message?: string;
}

export interface ListMeetingsResponse {
  items: Meeting[];
  total: number;
}

export interface CreateMeetingRequest {
  title: string;
  join_url: string;
  scheduled_start: string;
  scheduled_end?: string;
  auto_join?: boolean;
  join_offset_minutes?: number;
  /** 'auto' | language code. */
  transcription_language?: string;
}

export interface CreateMeetingResponse {
  meeting: Meeting;
  warning?: string;
}

export interface JoinMeetingRequest {
  join_url: string;
  title?: string;
  /** 'auto' | language code. */
  transcription_language?: string;
}

export interface JoinMeetingResponse {
  meeting: Pick<Meeting, 'id' | 'title' | 'platform' | 'status' | 'join_url' | 'recording_id'>;
  bot_id?: string;
  recording_id: string | null;
  /** True when a bot was already active for this link; nothing new was sent. */
  already_exists?: boolean;
}

export interface UpdateMeetingRequest {
  auto_join?: boolean;
  title?: string;
  transcription_language?: string;
}

export interface UpdateMeetingResponse {
  meeting: Meeting;
}

// Live Transcript types
export interface LiveTranscriptSegment {
  id: string;
  meeting_id: string;
  bot_run_id: string;
  user_id: string;
  segment_text: string;
  speaker_id: string | null;
  speaker_name: string | null;
  is_host: boolean;
  start_timestamp: number;
  end_timestamp: number;
  words: Array<{
    text: string;
    start_timestamp: number;
    end_timestamp: number;
  }> | null;
  is_partial: boolean;
  created_at: string;
}

export interface LiveTranscriptResponse {
  segments: LiveTranscriptSegment[];
  has_more: boolean;
}

export type LiveInsightType = 'fact_check' | 'key_point' | 'question' | 'contradiction';
export type VerificationStatus = 'verified' | 'disputed' | 'false' | 'unknown';

export interface LiveInsight {
  id: string;
  meeting_id: string;
  user_id: string;
  insight_type: LiveInsightType;
  content: string;
  context: string | null;
  related_meeting_id: string | null;
  related_recording_id: string | null;
  confidence: number | null;
  verification_status: VerificationStatus | null;
  timestamp_seconds: number | null;
  created_at: string;
}

export interface LiveInsightsResponse {
  insights: LiveInsight[];
}

// Phone Call types
export type PhoneCallStatus =
  | 'initiated'
  | 'ringing'
  | 'in_progress'
  | 'recording'
  | 'completed'
  | 'failed'
  | 'busy'
  | 'no_answer'
  | 'cancelled';

export interface VerifiedPhone {
  id: string;
  phone_number: string;
  verified_at: string;
  created_at: string;
}

export interface PhoneCall {
  id: string;
  user_id: string;
  from_number: string;
  to_number: string;
  to_name: string | null;
  twilio_call_sid: string | null;
  conference_sid: string | null;
  conference_name: string | null;
  recording_sid: string | null;
  status: PhoneCallStatus;
  is_recording: boolean;
  recording_url: string | null;
  recording_duration: number | null;
  recording_id: string | null;
  started_at: string | null;
  answered_at: string | null;
  recording_started_at: string | null;
  ended_at: string | null;
  created_at: string;
}

export interface ListVerifiedPhonesResponse {
  phones: VerifiedPhone[];
}

export interface ListPhoneCallsResponse {
  calls: PhoneCall[];
  total: number;
  limit: number;
  offset: number;
}

export interface SendVerificationRequest {
  phone_number: string;
}

export interface CheckVerificationRequest {
  phone_number: string;
  code: string;
}

export interface CheckVerificationResponse {
  verified: boolean;
  phone: VerifiedPhone;
}

export interface InitiateCallRequest {
  from: string;
  to: string;
  to_name?: string;
}

export interface InitiateCallResponse {
  call_id: string;
  status: PhoneCallStatus;
  twilio_call_sid: string;
}

export interface StartRecordingResponse {
  recording: boolean;
  conference_name: string;
}

export interface PhoneCallResponse {
  call: PhoneCall;
}

// Intelligence types (templates, follow-up email, cross-meeting chat)
export interface SummaryTemplate {
  id: string;
  name: string;
  description: string;
}

export interface SummaryTemplatesResponse {
  templates: SummaryTemplate[];
  default_template: string;
}

export interface FollowUpEmail {
  subject: string;
  body: string;
}

export interface ChatCitation {
  recording_id: string;
  title: string;
  snippet: string;
}

export interface CrossMeetingChatResponse {
  answer: string;
  citations: ChatCitation[];
}

export interface ActionItemsToTodosResponse {
  /** To-dos this call created. */
  todos: Todo[];
  skipped: number;
  /** Every to-do of this recording after the call, existing ones included (backend v97+). */
  recording_todos?: Todo[];
}

// Stitched live transcript (GET /api/meetings/:id/live-transcript/stitched)
export interface StitchedTranscriptSegment {
  id: string;
  speaker_label: string;
  speaker_index: number;
  text: string;
  start_time: number;
  end_time: number;
  confidence: number;
}

export interface StitchedLiveTranscript {
  full_text: string;
  segments: StitchedTranscriptSegment[];
  word_count: number;
  speaker_count: number;
  duration_seconds: number;
  source: string;
}
