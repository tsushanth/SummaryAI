'use client';

import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { RefreshCw, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { calendarNeedsReconnectText } from '@/lib/calendarConnect';
import type { CalendarConnection } from '@/types/api';

interface CalendarConnectionCardProps {
  connection: CalendarConnection;
  onSync: () => Promise<unknown>;
  onDisconnect: () => Promise<void>;
  onReconnect: () => Promise<void>;
  isSyncing: boolean;
  isDisconnecting: boolean;
  /** The off switch for recording every meeting from this calendar. */
  onToggleAutoJoin: (on: boolean) => Promise<void>;
  isTogglingAutoJoin: boolean;
}

/** "Your next meeting will be recorded" line under the switch. */
export function autoJoinStatusText(connection: CalendarConnection, now: Date = new Date()): string {
  if (!connection.auto_join) return 'Meetings from this calendar are not recorded automatically.';
  const next = connection.next_recorded_meeting;
  if (next) {
    const when = new Date(next.scheduled_start);
    const sameDay = when.toDateString() === now.toDateString();
    const time = when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const day = sameDay ? 'today' : when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    return `Your next meeting (${day}, ${time}) will be recorded. The Meeting Mind note-taker joins it a minute early.`;
  }
  return 'No video meetings in the next 14 days. New ones will be recorded automatically.';
}

function getProviderIcon(provider: string) {
  if (provider === 'google') {
    return (
      <svg className="w-5 h-5" viewBox="0 0 24 24">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        />
        <path
          fill="#EA4335"
          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        />
      </svg>
    );
  }
  // Microsoft
  return (
    <svg className="w-5 h-5" viewBox="0 0 23 23">
      <path fill="#f35325" d="M1 1h10v10H1z" />
      <path fill="#81bc06" d="M12 1h10v10H12z" />
      <path fill="#05a6f0" d="M1 12h10v10H1z" />
      <path fill="#ffba08" d="M12 12h10v10H12z" />
    </svg>
  );
}

function formatLastSynced(date: string | null) {
  if (!date) return 'Never synced';

  const now = new Date();
  const synced = new Date(date);
  const diffMs = now.getTime() - synced.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins} min ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${diffDays}d ago`;
}

export function CalendarConnectionCard({
  connection,
  onSync,
  onDisconnect,
  onReconnect,
  isSyncing,
  isDisconnecting,
  onToggleAutoJoin,
  isTogglingAutoJoin,
}: CalendarConnectionCardProps) {
  const autoJoin = connection.auto_join === true;
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {getProviderIcon(connection.provider)}
          <div>
            <p className="font-medium capitalize">
              {connection.provider === 'google' ? 'Google' : 'Microsoft'} Calendar
            </p>
            <p className="text-sm text-muted-foreground">{connection.provider_email}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground mr-2">
            {formatLastSynced(connection.last_synced_at)}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={onSync}
            disabled={isSyncing}
          >
            <RefreshCw
              className={cn('w-4 h-4 mr-1', isSyncing && 'animate-spin')}
            />
            Sync
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onDisconnect}
            disabled={isDisconnecting}
            className="text-destructive hover:text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      </div>
      {connection.sync_enabled && (
        <div className="mt-3 flex items-start justify-between gap-3 border-t pt-3">
          <div>
            <label htmlFor={`auto-join-${connection.id}`} className="text-sm font-medium">
              Record every meeting from this calendar
            </label>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {autoJoinStatusText(connection)}
            </p>
          </div>
          <button
            id={`auto-join-${connection.id}`}
            type="button"
            role="switch"
            aria-checked={autoJoin}
            disabled={isTogglingAutoJoin}
            onClick={() => onToggleAutoJoin(!autoJoin)}
            className={cn(
              'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50',
              autoJoin ? 'bg-primary' : 'bg-muted'
            )}
          >
            <span
              className={cn(
                'inline-block h-5 w-5 rounded-full bg-white shadow transition-transform',
                autoJoin ? 'translate-x-5' : 'translate-x-0.5'
              )}
            />
          </button>
        </div>
      )}
      {!connection.sync_enabled && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-destructive">
          <span>{calendarNeedsReconnectText(connection.provider)}</span>
          <Button variant="outline" size="sm" onClick={onReconnect}>
            Connect again
          </Button>
        </div>
      )}
    </Card>
  );
}
