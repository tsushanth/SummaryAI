'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/auth/AuthProvider';
import { isAppPath, isInternalBrowser, posthogKey } from '@/lib/analytics';
import { initPostHog, identifyUser, resetUser, type PostHogLike } from '@/lib/posthogClient';
import { readFirstSource } from '@/lib/firstSource';

// NEXT_PUBLIC_* is inlined at build time, so it has to be read as this exact expression.
const KEY = posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY });

let loading: Promise<PostHogLike> | null = null;
let identifiedAs: string | null = null;

// posthog-js is fetched only when it is about to be used: no key, or a public page, and the library is never downloaded.
function loadPostHog(): Promise<PostHogLike> {
  if (!loading) loading = import('posthog-js').then((m) => m.default as unknown as PostHogLike);
  return loading;
}

/**
 * PostHog for signed-in pages only: mounted by the dashboard and checkout layouts, and active only on app routes (lib/analytics.ts
 * surfaceOf) for a signed-in user. Without NEXT_PUBLIC_POSTHOG_KEY it does nothing and posthog-js is never loaded.
 */
export default function AppAnalytics() {
  const pathname = usePathname();
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;

  const active = !!KEY && !!userId && isAppPath(pathname);

  // Start, then identify by the internal account id (Supabase user id, never the email).
  useEffect(() => {
    if (!active || !userId) return;
    void loadPostHog().then((ph) => {
      if (!initPostHog(KEY, ph, isInternalBrowser())) return;
      if (identifiedAs !== userId) {
        identifiedAs = userId;
        identifyUser(ph, userId, readFirstSource());
      }
    });
  }, [active, userId]);

  // Signed out while the app was open: forget the person on this browser so the next account is not merged into it.
  useEffect(() => {
    if (!KEY || authLoading || userId || !identifiedAs) return;
    identifiedAs = null;
    void loadPostHog().then((ph) => resetUser(ph, isInternalBrowser()));
  }, [authLoading, userId]);

  // One page view per route.
  useEffect(() => {
    if (!active) return;
    void loadPostHog().then((ph) => ph.capture('$pageview', { $current_url: window.location.href }));
  }, [active, pathname]);

  return null;
}
