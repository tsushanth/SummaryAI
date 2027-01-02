'use client';

import useSWR from 'swr';
import { useState, useCallback } from 'react';
import {
  getCalendarConnections,
  connectCalendar,
  disconnectCalendar,
  syncCalendars,
  setCalendarAutoJoin,
} from '@/lib/api/calendar';
import { openCalendarSignIn } from '@/lib/calendarConnect';
import type { CalendarProvider } from '@/types/api';

// Global message handler for OAuth callbacks
type OAuthMessageHandler = (event: MessageEvent) => void;
let globalOAuthHandler: OAuthMessageHandler | null = null;

function setOAuthMessageHandler(handler: OAuthMessageHandler | null) {
  // Remove old handler if exists
  if (globalOAuthHandler) {
    window.removeEventListener('message', globalOAuthHandler);
  }
  globalOAuthHandler = handler;
  if (handler) {
    window.addEventListener('message', handler);
  }
}

export function useCalendarConnections() {
  const { data, error, isLoading, mutate } = useSWR(
    'calendar-connections',
    () => getCalendarConnections(),
    {
      revalidateOnFocus: true,
    }
  );

  return {
    connections: data?.connections ?? [],
    isLoading,
    error,
    refresh: mutate,
  };
}

export function useConnectCalendar() {
  const [isConnecting, setIsConnecting] = useState(false);
  const { refresh } = useCalendarConnections();

  const connect = useCallback(
    async (provider: CalendarProvider) => {
      setIsConnecting(true);
      try {
        // Open OAuth popup
        const width = 500;
        const height = 600;
        const left = window.screenX + (window.outerWidth - width) / 2;
        const top = window.screenY + (window.outerHeight - height) / 2;

        const popup = await openCalendarSignIn(
          () => window.open('', 'calendar-oauth', `width=${width},height=${height},left=${left},top=${top},popup=yes`),
          async () => (await connectCalendar(provider)).auth_url
        );

        // Cleanup function
        const cleanup = () => {
          setOAuthMessageHandler(null);
          clearInterval(pollTimer);
          window.removeEventListener('storage', storageHandler);
          setIsConnecting(false);
        };

        // Listen for postMessage from OAuth callback page
        const messageHandler = (event: MessageEvent) => {
          // Check if message is from our OAuth flow
          if (event.data?.type === 'calendar-connected' || event.data?.type === 'calendar-error') {
            cleanup();
            refresh();

            // Close the window only on success: on a failure it shows the reason, which the person has to read.
            if (event.data.type !== 'calendar-connected') return;
            try {
              if (popup && !popup.closed) {
                popup.close();
              }
            } catch {
              // May fail due to COOP
            }
          }
        };
        setOAuthMessageHandler(messageHandler);

        // Listen for localStorage changes (works across origins)
        const storageHandler = (event: StorageEvent) => {
          if (event.key === 'calendar-oauth-complete' && event.newValue) {
            try {
              const data = JSON.parse(event.newValue);
              if (data.type === 'calendar-connected' || data.type === 'calendar-error') {
                cleanup();
                refresh();
                // Clear the localStorage item
                localStorage.removeItem('calendar-oauth-complete');
              }
            } catch {
              // Ignore parse errors
            }
          }
        };
        window.addEventListener('storage', storageHandler);

        // Also check localStorage on interval (same-tab fallback)
        const pollTimer = setInterval(() => {
          // Check localStorage for completion signal
          try {
            const storedData = localStorage.getItem('calendar-oauth-complete');
            if (storedData) {
              const data = JSON.parse(storedData);
              // Only process if recent (within last 30 seconds)
              if (data.timestamp && Date.now() - data.timestamp < 30000) {
                cleanup();
                refresh();
                localStorage.removeItem('calendar-oauth-complete');
                return;
              }
            }
          } catch {
            // Ignore errors
          }

          // Also try to check if popup closed (may fail due to COOP)
          try {
            if (popup?.closed) {
              cleanup();
              refresh();
            }
          } catch {
            // COOP blocks access to popup.closed - continue polling
          }
        }, 500);

        // Timeout after 5 minutes
        setTimeout(() => {
          cleanup();
        }, 300000);
      } catch (error) {
        setIsConnecting(false);
        throw error;
      }
    },
    [refresh]
  );

  return {
    connect,
    isConnecting,
  };
}

export function useDisconnectCalendar() {
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const { refresh } = useCalendarConnections();

  const disconnect = useCallback(
    async (provider: CalendarProvider) => {
      setIsDisconnecting(true);
      try {
        await disconnectCalendar(provider);
        await refresh();
      } finally {
        setIsDisconnecting(false);
      }
    },
    [refresh]
  );

  return {
    disconnect,
    isDisconnecting,
  };
}

export function useSyncCalendars() {
  const [isSyncing, setIsSyncing] = useState(false);
  const { refresh } = useCalendarConnections();

  const sync = useCallback(async () => {
    setIsSyncing(true);
    try {
      const result = await syncCalendars();
      await refresh();
      return result;
    } finally {
      setIsSyncing(false);
    }
  }, [refresh]);

  return {
    sync,
    isSyncing,
  };
}

/** The per-calendar auto-join switch. The server answers with the updated list, which replaces the cached one. */
export function useCalendarAutoJoin() {
  const [isToggling, setIsToggling] = useState(false);
  const { refresh } = useCalendarConnections();
  const toggle = useCallback(
    async (provider: CalendarProvider, on: boolean) => {
      setIsToggling(true);
      try {
        const updated = await setCalendarAutoJoin(provider, on);
        await refresh(updated, { revalidate: false });
      } finally {
        setIsToggling(false);
      }
    },
    [refresh]
  );
  return { toggle, isToggling };
}
