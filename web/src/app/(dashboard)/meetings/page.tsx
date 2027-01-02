'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Link as LinkIcon, Calendar, Loader2, RefreshCw } from 'lucide-react';
import {
  useCalendarConnections,
  useConnectCalendar,
  useDisconnectCalendar,
  useSyncCalendars,
  useCalendarAutoJoin,
} from '@/hooks/useCalendar';
import { calendarConnectMessage, NO_VIDEO_MEETINGS_TEXT } from '@/lib/calendarConnect';
import { reportUnexpectedWebFailure } from '@/components/WebFailureReporter';
import { useMeetings, useCreateMeeting, useJoinMeeting, useUpdateMeeting } from '@/hooks/useMeetings';
import { CalendarConnectionCard } from '@/components/meetings/CalendarConnectionCard';
import { ConnectCalendarButton } from '@/components/meetings/ConnectCalendarButton';
import { MeetingCard } from '@/components/meetings/MeetingCard';
import { JoinMeetingModal } from '@/components/meetings/JoinMeetingModal';
import { coachSession } from '@/lib/coaching/browser';
import { COACH_TEXT } from '@/lib/coaching/messages';
import type { CreateMeetingRequest, JoinMeetingRequest } from '@/types/api';

export default function MeetingsPage() {
  const router = useRouter();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSyncingAfterConnect, setIsSyncingAfterConnect] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const prevConnectionCount = useRef<number>(0);

  // Calendar hooks
  const { connections, isLoading: isLoadingConnections } = useCalendarConnections();
  const { connect, isConnecting } = useConnectCalendar();
  const { disconnect, isDisconnecting } = useDisconnectCalendar();
  const { sync, isSyncing } = useSyncCalendars();
  const { toggle: toggleCalendarAutoJoin, isToggling: isTogglingAutoJoin } = useCalendarAutoJoin();

  // Meetings hooks
  const { meetings, isLoading: isLoadingMeetings, refresh: refreshMeetings, isValidating: isRefreshing } = useMeetings();
  const { create, isCreating } = useCreateMeeting();
  const { update, isUpdating } = useUpdateMeeting();
  const { join, isJoining } = useJoinMeeting();

  const hasGoogleConnection = connections.some((c) => c.provider === 'google');
  const hasMicrosoftConnection = connections.some((c) => c.provider === 'microsoft');

  // When a new calendar is connected, refresh meetings after a delay
  // (backend syncs meetings in background after OAuth callback)
  useEffect(() => {
    if (!isLoadingConnections && connections.length > prevConnectionCount.current) {
      // New connection detected - show syncing state and poll for meetings
      setIsSyncingAfterConnect(true);

      // Poll for meetings a few times to catch the background sync
      const pollMeetings = async () => {
        for (let i = 0; i < 5; i++) {
          await new Promise(resolve => setTimeout(resolve, 2000)); // Wait 2s
          await refreshMeetings();
        }
        setIsSyncingAfterConnect(false);
      };
      pollMeetings();
    }
    prevConnectionCount.current = connections.length;
  }, [connections.length, isLoadingConnections, refreshMeetings]);

  // A sign-in that cannot start says why; it used to fail without a word.
  const handleConnect = async (provider: 'google' | 'microsoft') => {
    setBanner(null);
    try {
      await connect(provider);
    } catch (error) {
      setBanner(calendarConnectMessage(error));
      reportUnexpectedWebFailure('calendar_connect', error, { provider });
    }
  };

  const handleAddMeeting = async (data: CreateMeetingRequest, { coachWanted }: { coachWanted: boolean }) => {
    const result = await create(data);
    const notices = [result?.warning, coachWanted ? COACH_TEXT.notStartedForAdded : null].filter(Boolean);
    if (notices.length) {
      setBanner(notices.join(' '));
    }
    return result;
  };

  const handleJoinNow = async (data: JoinMeetingRequest, { coachPersona }: { coachPersona: string | null }) => {
    const result = await join(data);
    if (coachPersona && result.recording_id) {
      // The tab-wide store takes it from here; the meeting page shows the tips.
      coachSession().start(result.meeting.id, result.recording_id, coachPersona);
      router.push(`/meetings/${result.meeting.id}`);
      return;
    }
    setBanner(
      coachPersona
        ? COACH_TEXT.noRecording
        : result.already_exists
          ? 'A bot is already in this meeting or on its way.'
          : 'The bot is on its way. If the meeting has a waiting room, admit "Meeting Mind".'
    );
  };

  const handleToggleAutoJoin = async (id: string, autoJoin: boolean) => {
    try {
      await update(id, { auto_join: autoJoin });
    } catch {
      setBanner('Could not update auto-record for this meeting. Please try again in a moment.');
    }
  };

  const handleDisconnect = async (provider: 'google' | 'microsoft') => {
    await disconnect(provider);
    // Refresh meetings list since backend deletes calendar-sourced meetings on disconnect
    await refreshMeetings();
  };

  const failedMeetings = meetings.filter((m) => m.status === 'failed').reverse();
  const upcomingMeetings = meetings.filter(
    (m) => m.status !== 'completed' && m.status !== 'cancelled' && m.status !== 'failed'
  );
  const pastMeetings = meetings.filter(
    (m) => m.status === 'completed' || m.status === 'cancelled'
  );

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Meetings</h1>
          <p className="text-muted-foreground">
            Manage calendar connections and upcoming meetings
          </p>
        </div>
        <Button onClick={() => setIsModalOpen(true)}>
          <LinkIcon className="w-4 h-4 mr-2" />
          Join via Link
        </Button>
      </div>

      {banner && (
        <div className="mb-6 flex items-start justify-between gap-4 rounded-md bg-amber-500/10 border border-amber-500/30 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <span>{banner}</span>
          <button onClick={() => setBanner(null)} className="shrink-0 text-amber-800 dark:text-amber-300 hover:text-foreground">
            Dismiss
          </button>
        </div>
      )}

      {/* Calendar Connections Section */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Connected Calendars</h2>
          {connections.length > 0 && (
            <Button variant="outline" size="sm" onClick={sync} disabled={isSyncing}>
              <RefreshCw className={`w-4 h-4 mr-2 ${isSyncing ? 'animate-spin' : ''}`} />
              Sync All
            </Button>
          )}
        </div>

        {isLoadingConnections ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
          </div>
        ) : connections.length === 0 ? (
          <Card className="p-6 text-center">
            <div className="w-12 h-12 bg-secondary rounded-full flex items-center justify-center mx-auto mb-3">
              <Calendar className="w-6 h-6 text-muted-foreground" />
            </div>
            <h3 className="font-medium mb-2">No calendars connected</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Connect your calendar to automatically sync meetings
            </p>
            <div className="flex justify-center gap-3">
              <ConnectCalendarButton
                provider="google"
                onConnect={handleConnect}
                isConnecting={isConnecting}
              />
              <ConnectCalendarButton
                provider="microsoft"
                onConnect={handleConnect}
                isConnecting={isConnecting}
              />
            </div>
          </Card>
        ) : (
          <div className="space-y-3">
            {connections.map((connection) => (
              <CalendarConnectionCard
                key={connection.id}
                connection={connection}
                onSync={sync}
                onDisconnect={() => handleDisconnect(connection.provider)}
                onReconnect={() => handleConnect(connection.provider)}
                isSyncing={isSyncing}
                isDisconnecting={isDisconnecting}
                onToggleAutoJoin={async (on) => {
                  await toggleCalendarAutoJoin(connection.provider, on);
                  refreshMeetings();
                }}
                isTogglingAutoJoin={isTogglingAutoJoin}
              />
            ))}
            <div className="flex gap-3 mt-3">
              {!hasGoogleConnection && (
                <ConnectCalendarButton
                  provider="google"
                  onConnect={handleConnect}
                  isConnecting={isConnecting}
                />
              )}
              {!hasMicrosoftConnection && (
                <ConnectCalendarButton
                  provider="microsoft"
                  onConnect={handleConnect}
                  isConnecting={isConnecting}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Recently failed: kept visible so the reason can be read */}
      {failedMeetings.length > 0 && (
        <div className="mb-8">
          <h2 className="text-lg font-semibold mb-4">Could not record</h2>
          <div className="space-y-3">
            {failedMeetings.map((meeting) => (
              <MeetingCard
                key={meeting.id}
                meeting={meeting}
                onToggleAutoJoin={handleToggleAutoJoin}
                isUpdating={isUpdating}
              />
            ))}
          </div>
        </div>
      )}

      {/* Upcoming Meetings Section */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Upcoming Meetings</h2>
          <Button variant="ghost" size="sm" onClick={() => refreshMeetings()} disabled={isRefreshing}>
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {isLoadingMeetings || isSyncingAfterConnect ? (
          <div className="flex flex-col items-center justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-primary mb-2" />
            {isSyncingAfterConnect && (
              <p className="text-sm text-muted-foreground">Syncing calendar events...</p>
            )}
          </div>
        ) : upcomingMeetings.length === 0 ? (
          <Card className="p-6 text-center">
            <div className="w-12 h-12 bg-secondary rounded-full flex items-center justify-center mx-auto mb-3">
              <Calendar className="w-6 h-6 text-muted-foreground" />
            </div>
            <h3 className="font-medium mb-2">No upcoming meetings</h3>
            <p className="text-sm text-muted-foreground mb-4">
              {connections.some((c) => c.sync_enabled)
                ? NO_VIDEO_MEETINGS_TEXT
                : connections.length > 0
                  ? 'Connect your calendar again to see its meetings here'
                  : 'Connect a calendar or add a meeting manually'}
            </p>
            <Button variant="outline" onClick={() => setIsModalOpen(true)}>
              <LinkIcon className="w-4 h-4 mr-2" />
              Add Meeting via Link
            </Button>
          </Card>
        ) : (
          <div className="space-y-3">
            {upcomingMeetings.map((meeting) => (
              <MeetingCard
                key={meeting.id}
                meeting={meeting}
                onToggleAutoJoin={handleToggleAutoJoin}
                isUpdating={isUpdating}
              />
            ))}
          </div>
        )}
      </div>

      {/* Past Meetings Section */}
      {pastMeetings.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">Past Meetings</h2>
            <p className="text-sm text-muted-foreground">
              Recordings are available in the{' '}
              <Link href="/recordings" className="text-primary hover:underline">
                Recordings
              </Link>{' '}
              tab
            </p>
          </div>
          <div className="space-y-3">
            {pastMeetings.map((meeting) => (
              <MeetingCard
                key={meeting.id}
                meeting={meeting}
                onToggleAutoJoin={handleToggleAutoJoin}
                isUpdating={isUpdating}
              />
            ))}
          </div>
        </div>
      )}

      {/* Join Meeting Modal */}
      {isModalOpen && (
        <JoinMeetingModal
          isOpen
          onClose={() => setIsModalOpen(false)}
          onSubmit={handleAddMeeting}
          onJoinNow={handleJoinNow}
          isSubmitting={isCreating}
          isJoining={isJoining}
        />
      )}
    </div>
  );
}
