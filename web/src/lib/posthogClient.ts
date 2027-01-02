// PostHog for the signed-in pages of meetingmind.org (owner standard 2026-12-08). Kept free of React and of the posthog-js import so it can
// be tested with a fake client: the component passes the real one in.
//
// No key (NEXT_PUBLIC_POSTHOG_KEY unset) means nothing loads and nothing is sent.

import { scrubProps } from './analyticsScrub.ts';
import type { FirstSource } from './firstSource.ts';

export const APP_NAME = 'meetingmind';
export const SURFACE = 'app';

/** The part of the posthog-js API this app uses. */
export interface PostHogLike {
  init(key: string, config: Record<string, unknown>): unknown;
  register(props: Record<string, unknown>): void;
  identify(id: string, set?: Record<string, unknown>, setOnce?: Record<string, unknown>): void;
  capture(event: string, props?: Record<string, unknown>): void;
  reset(): void;
}

interface CapturedEvent {
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** before_send: strips share tokens, bearer tokens and reset tokens from every string of every event. */
export function scrubEvent<T extends CapturedEvent | null>(cp: T): T {
  if (!cp) return cp;
  // posthog-js puts document.title on $pageview; a page whose title names a recording must not send it.
  if (cp.properties && 'title' in cp.properties) delete cp.properties.title;
  cp.properties = scrubProps(cp.properties);
  cp.$set = scrubProps(cp.$set);
  cp.$set_once = scrubProps(cp.$set_once);
  return cp;
}

export function posthogConfig(): Record<string, unknown> {
  return {
    api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com',
    person_profiles: 'identified_only',
    autocapture: false,
    capture_pageview: false, // one manual $pageview per route (AppAnalytics)
    capture_pageleave: false,
    capture_exceptions: true,
    disable_session_recording: true,
    capture_performance: false,
    capture_dead_clicks: false,
    enable_heatmaps: false,
    disable_surveys: true,
    advanced_disable_feature_flags: true,
    before_send: scrubEvent,
  };
}

let started = false;

/** Starts PostHog once. Returns false (and does nothing at all) when there is no key or no browser. */
export function initPostHog(key: string | undefined, ph: PostHogLike, internal: boolean, inBrowser: boolean = typeof window !== 'undefined'): boolean {
  if (!key || !inBrowser) return false;
  if (started) return true;
  started = true;
  ph.init(key, posthogConfig());
  // Super properties: every later event carries them, so reports filter by app and drop staff with one condition.
  registerSuperProps(ph, internal);
  return true;
}

function registerSuperProps(ph: PostHogLike, internal: boolean): void {
  ph.register({ app: APP_NAME, surface: SURFACE, internal });
}

/** On sign-out: forget the person on this browser (so the next account is not merged into it) and keep the super properties. */
export function resetUser(ph: PostHogLike, internal: boolean): void {
  ph.reset();
  registerSuperProps(ph, internal);
}

/** Identify by the internal account id (never an email or phone). first_source is set once and never overwritten. */
export function identifyUser(ph: PostHogLike, userId: string, first: FirstSource | undefined): void {
  ph.identify(userId, undefined, first ? { first_source: first } : undefined);
}

/** Test hook. */
export function _resetForTests(): void {
  started = false;
}
