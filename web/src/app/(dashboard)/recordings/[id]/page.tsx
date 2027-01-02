'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useRecording } from '@/hooks/useRecordings';
import { StatusBadge, isLiveRecording } from '@/components/recordings/StatusBadge';
import { TranscriptViewer } from '@/components/recordings/TranscriptViewer';
import { SummaryCard } from '@/components/recordings/SummaryCard';
import { QAChat } from '@/components/recordings/QAChat';
import { AudioPlayer, type SeekRequest } from '@/components/audio/AudioPlayer';
import { Skeleton } from '@/components/ui/skeleton';
import { ExportMenu } from '@/components/recordings/ExportMenu';
import { ShareLinkPanel } from '@/components/recordings/ShareLinkPanel';
import { EmailSummaryPanel } from '@/components/recordings/EmailSummaryPanel';
import { RecordingOrganizer } from '@/components/recordings/RecordingOrganizer';
import { SummaryTemplatePanel } from '@/components/recordings/SummaryTemplatePanel';
import { ActionItemsToTodosButton } from '@/components/recordings/ActionItemsToTodosButton';
import { DeleteRecordingDialog } from '@/components/recordings/DeleteRecordingDialog';
import { Button } from '@/components/ui/button';
import { canDeleteRecording } from '@/lib/recordingDelete';
import { formatDuration, formatDate } from '@/lib/utils/audio';
import { hasKnownDuration } from '@/lib/recordingDuration';
import {
  ArrowLeft,
  Clock,
  FileText,
  Calendar,
  Loader2,
  Star,
  Globe,
  Trash2,
} from 'lucide-react';

// Language code to display name mapping (Deepgram supported languages)
const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  hi: 'Hindi',
  ru: 'Russian',
  tr: 'Turkish',
  pl: 'Polish',
  uk: 'Ukrainian',
  vi: 'Vietnamese',
  id: 'Indonesian',
  th: 'Thai',
  ar: 'Arabic',
  cs: 'Czech',
  da: 'Danish',
  fi: 'Finnish',
  el: 'Greek',
  he: 'Hebrew',
  hu: 'Hungarian',
  ms: 'Malay',
  no: 'Norwegian',
  ro: 'Romanian',
  sk: 'Slovak',
  sv: 'Swedish',
  ta: 'Tamil',
  te: 'Telugu',
  bn: 'Bengali',
  tl: 'Tagalog',
  'zh-TW': 'Cantonese',
};
import Link from 'next/link';
import { cn } from '@/lib/utils/cn';
import { updateRecording, updateSpeakerNames } from '@/lib/api/recordings';
import { TalkTimeCard } from '@/components/recordings/TalkTimeCard';
import { SpeakerTimeline } from '@/components/recordings/VoiceRibbon';
import { useRecordingAnalytics } from '@/hooks/useRecordingAnalytics';
import { NoSummaryNotice } from '@/components/recordings/NoSummaryNotice';
import { getSummaryView } from '@/lib/summaryState';
import { recordingBotFailureReason } from '@/lib/meetingFailure';
import { summaryViewedState } from '@/lib/activation';
import { track } from '@/lib/activationClient';
import { CoachPanel } from '@/components/coaching/CoachPanel';
import { useCoaching } from '@/hooks/useCoaching';

type Tab = 'summary' | 'transcript' | 'qa';

export default function RecordingDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { recording, transcript, summary, audioUrl, summaryStatus, summaryMinSeconds, isLoading, refresh } =
    useRecording(id);
  const { analytics } = useRecordingAnalytics(
    id,
    recording?.status === 'completed',
    JSON.stringify(transcript?.speaker_names ?? {})
  );
  const [activeTab, setActiveTab] = useState<Tab>('summary');
  const [currentTime, setCurrentTime] = useState(0);
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);
  const [isUpdatingSpeakers, setIsUpdatingSpeakers] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // AI Coach belongs to meeting-bot recordings: live tips during the call, kept here afterwards.
  const coach = useCoaching(recording?.meeting_id, recording?.meeting_id ? recording.id : null);

  // Activation funnel: the user saw a result (a summary, or the "too short / no speech" notice). Once per recording per tab session.
  useEffect(() => {
    if (!recording || activeTab !== 'summary' || isLoading) return;
    const kind = getSummaryView({
      status: recording.status, error_code: recording.error_code, hasSummary: !!summary,
      summary_status: summaryStatus, summary_min_seconds: summaryMinSeconds,
    }).kind;
    const state = summaryViewedState(kind);
    if (!state) return;
    try {
      const key = `mm_act_sv_${recording.id}`;
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, '1');
    } catch { /* storage unusable: may emit twice, harmless */ }
    track('summary_viewed', { state });
  }, [recording, summary, summaryStatus, summaryMinSeconds, activeTab, isLoading]);

  const handleSeek = (time: number) => {
    // Moves the audio player; its timeupdate then keeps currentTime in sync
    setCurrentTime(time);
    setSeekRequest({ time, nonce: Date.now() });
  };

  const toggleFavorite = async () => {
    if (!recording) return;
    await updateRecording(recording.id, { is_favorite: !recording.is_favorite });
    refresh();
  };

  const handleSpeakerNameChange = async (speakerNames: Record<string, string>) => {
    if (!recording) return;
    setIsUpdatingSpeakers(true);
    try {
      await updateSpeakerNames(recording.id, speakerNames);
      refresh();
    } catch (error) {
      console.error('Failed to update speaker names:', error);
    } finally {
      setIsUpdatingSpeakers(false);
    }
  };

  if (isLoading) {
    return (
      <div role="status" aria-label="Loading recording" className="space-y-4 p-4 sm:p-8">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-40 w-full" />
        <span className="sr-only">Loading recording</span>
      </div>
    );
  }

  if (!recording) {
    return (
      <div className="p-4 sm:p-8">
        <Link
          href="/recordings"
          className="mb-4 inline-flex min-h-[44px] items-center rounded-md text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
          Back to recordings
        </Link>
        <div className="py-20 text-center">
          <p className="text-muted-foreground">Recording not found</p>
        </div>
      </div>
    );
  }

  const isLive = isLiveRecording(recording);
  const noSummaryView = getSummaryView({
    status: recording.status,
    error_code: recording.error_code,
    hasSummary: false,
    summary_status: summaryStatus,
    summary_min_seconds: summaryMinSeconds,
  });
  const isProcessing = ['pending', 'uploading', 'uploaded', 'transcribing', 'summarizing'].includes(
    recording.status
  );
  const botFailureReason = recordingBotFailureReason(recording);

  return (
    // Phones: the page grows and <main> scrolls it. A fixed h-full here let the tall
    // header take all the height and squeezed the tab content (summary) to 0 px.
    // md+: fixed height, so the header stays put and only the content scrolls.
    <div className="flex min-h-full flex-col md:h-full">
      {/* Header: the heading of the minutes */}
      <div className="border-b border-border bg-card px-4 pb-4 pt-3 sm:px-8">
        <Link
          href="/recordings"
          className="mb-2 inline-flex min-h-[44px] items-center rounded-md text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
          Back to recordings
        </Link>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-80">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-3xl font-semibold leading-tight tracking-tight">{recording.title}</h1>
              <StatusBadge status={recording.status} live={isLive} errorCode={recording.error_code} />
              <button
                onClick={toggleFavorite}
                aria-pressed={recording.is_favorite}
                aria-label={recording.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
                className="flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent"
              >
                <Star
                  className={cn(
                    'h-5 w-5',
                    recording.is_favorite ? 'fill-warning text-warning' : 'text-muted-foreground'
                  )}
                  aria-hidden="true"
                />
              </button>
            </div>
            <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground tabular">
              <div className="flex items-center gap-1.5">
                <Calendar className="h-4 w-4" aria-hidden="true" />
                <dt className="sr-only">Recorded</dt>
                <dd>{formatDate(recording.created_at)}</dd>
              </div>
              {/* Unknown length (older web recordings that never stored one): hide it rather than print 0:00. */}
              {(isLive || hasKnownDuration(recording.duration_seconds)) && (
                <div className="flex items-center gap-1.5">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <dt className="sr-only">Length</dt>
                  <dd>{isLive ? 'In progress' : formatDuration(recording.duration_seconds)}</dd>
                </div>
              )}
              {recording.word_count ? (
                <div className="flex items-center gap-1.5">
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  <dd>{recording.word_count.toLocaleString()}</dd>
                  <dt>words</dt>
                </div>
              ) : null}
              {recording.language && (
                <div className="flex items-center gap-1.5">
                  <Globe className="h-4 w-4" aria-hidden="true" />
                  <dt className="sr-only">Language</dt>
                  <dd>{LANGUAGE_NAMES[recording.language] || recording.language.toUpperCase()}</dd>
                </div>
              )}
            </dl>
            <RecordingOrganizer recording={recording} onChanged={refresh} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ExportMenu recording={recording} summary={summary} transcript={transcript} audioUrl={audioUrl} />
            <ShareLinkPanel recordingId={recording.id} />
            <EmailSummaryPanel recordingId={recording.id} />
            {canDeleteRecording(recording) && (
              <Button variant="outline" onClick={() => setConfirmDelete(true)} className="text-destructive">
                <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                Delete
              </Button>
            )}
          </div>
        </div>

        {/* Speaker timeline: who spoke when, click to jump */}
        {transcript && transcript.segments.length > 0 && (
          <SpeakerTimeline
            className="mt-4"
            segments={transcript.segments}
            speakerNames={transcript.speaker_names}
            currentTime={currentTime}
            onSeek={handleSeek}
          />
        )}

        {botFailureReason && (
          <div role="alert" className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-foreground">
            {botFailureReason}
          </div>
        )}

        {/* Processing banner */}
        {isProcessing && (
          <div role="status" className="mt-4 flex items-center gap-3 rounded-md bg-mark p-3 text-mark-foreground">
            {isLive ? (
              <span className="h-3 w-3 rounded-full bg-destructive animate-pulse motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            )}
            <span>
              {isLive
                ? 'Recording in progress. The transcript and summary appear after the meeting ends.'
                : recording.status === 'pending'
                ? recording.meeting_id
                  ? 'The meeting bot is joining. If your meeting has a waiting room, admit "Meeting Mind".'
                  : 'Waiting for meeting to start...'
                : recording.status === 'transcribing'
                  ? 'Transcribing audio...'
                  : recording.status === 'summarizing'
                    ? 'Generating summary...'
                    : 'Processing...'}
            </span>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="border-b border-border bg-card px-4 sm:px-8">
        <nav className="flex gap-6" role="tablist" aria-label="Recording sections">
          {(['summary', 'transcript', 'qa'] as Tab[]).map((tab) => (
            <button
              key={tab}
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              className={cn(
                'flex min-h-[44px] items-center gap-1.5 border-b-[3px] py-2 text-sm font-semibold capitalize transition-colors',
                activeTab === tab
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              )}
            >
              {tab === 'qa' ? 'Q&A' : tab}
            </button>
          ))}
        </nav>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto px-4 py-6 sm:px-8">
        {coach.state && (
          <CoachPanel state={coach.state} onStop={coach.stop} onRetry={coach.retry} className="mb-6 max-w-3xl" />
        )}

        {activeTab === 'transcript' && (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0 max-w-3xl space-y-4">
              {transcript ? (
                <TranscriptViewer
                  transcript={transcript}
                  currentTime={currentTime}
                  onSeek={handleSeek}
                  onSpeakerNameChange={handleSpeakerNameChange}
                  isUpdating={isUpdatingSpeakers}
                />
              ) : (
                <div className="py-10 text-muted-foreground">
                  {isProcessing ? (
                    <p>Transcript will appear here once processing is complete.</p>
                  ) : (
                    <p>No transcript available.</p>
                  )}
                </div>
              )}
            </div>
            {analytics && (
              <aside aria-label="Talk time" className="order-first lg:order-none">
                <div className="lg:sticky lg:top-0">
                  <TalkTimeCard analytics={analytics} />
                </div>
              </aside>
            )}
          </div>
        )}

        {activeTab === 'summary' && (
          <div className="max-w-3xl">
            {summary ? (
              <>
                <SummaryCard
                  summary={summary}
                  speakerNames={transcript?.speaker_names}
                  actionItemsFooter={
                    <ActionItemsToTodosButton
                      recordingId={recording.id}
                      actionItemTodosAt={recording.action_item_todos_at}
                    />
                  }
                />
                {/* Style controls come after the content people came to read */}
                <div className="mt-10">
                  <SummaryTemplatePanel
                    recordingId={recording.id}
                    currentTemplate={recording.summary_template}
                    onRegenerated={refresh}
                  />
                </div>
              </>
            ) : (
              noSummaryView.kind !== 'summary' && <NoSummaryNotice view={noSummaryView} />
            )}
          </div>
        )}

        {activeTab === 'qa' && (
          <div className="h-[500px] max-w-3xl">
            <QAChat
              recordingId={recording.id}
              isReady={recording.status === 'completed'}
              onSeek={handleSeek}
            />
          </div>
        )}
      </div>

      <DeleteRecordingDialog
        recording={recording}
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onDeleted={() => router.push('/recordings')}
      />

      {/* Audio Player */}
      {audioUrl && (
        <div className="border-t border-border bg-card p-3 sm:p-4">
          <div className="mx-auto max-w-3xl">
            <AudioPlayer
              src={audioUrl}
              onTimeUpdate={setCurrentTime}
              seekRequest={seekRequest}
              knownDuration={recording.duration_seconds}
            />
          </div>
        </div>
      )}
    </div>
  );
}
