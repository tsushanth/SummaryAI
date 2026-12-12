'use client';

import { useEffect } from 'react';
import { captureFirstSource } from '@/lib/firstSource';
import { posthogKey } from '@/lib/analytics';

/** Mounted once in the root layout. Keeps the first-touch source in this browser, only when PostHog is on in this build. Renders nothing. */
export default function FirstSourceCapture() {
  useEffect(() => {
    if (!posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY })) return;
    captureFirstSource(window.location.search, window.location.pathname, document.referrer, window.location.hostname);
  }, []);
  return null;
}
