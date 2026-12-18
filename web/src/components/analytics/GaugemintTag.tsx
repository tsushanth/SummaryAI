'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { applyOptOutFromUrl, isCountedPath, loadGaugemintTagInBrowser } from '@/lib/analytics';

/**
 * The Gaugemint visit counter (our own cookieless analytics). Mounted once in the root layout. The script is added the first time the
 * visitor is on a public page (lib/analytics.ts COUNTED_PATHS) and never on a signed-in, admin or token page. Once loaded it survives
 * single-page navigation, so the tag's own `data-include` allowlist keeps it from counting anything outside the public pages.
 */
export default function GaugemintTag() {
  const pathname = usePathname();
  useEffect(() => {
    applyOptOutFromUrl();
  }, []);
  useEffect(() => {
    if (isCountedPath(pathname)) loadGaugemintTagInBrowser();
  }, [pathname]);
  return null;
}
