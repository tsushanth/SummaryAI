'use client'

import { useEffect } from 'react'
import { isIgnorableWebFailure, robotRuntimeReason } from '@/lib/failureNoise'

const ENDPOINT = 'https://app-failure-reporter.t-sushanth.workers.dev/v1/report'
const KEY = 'afr_a60112f598c3f7206a8ecb8866dc22c3'
const MAX_PER_PAGE_LOAD = 10

let sent = 0

export function reportWebFailure(flow: string, err: unknown, extra: Record<string, string> = {}) {
  try {
    if (sent >= MAX_PER_PAGE_LOAD || typeof window === 'undefined') return
    if (/^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) return
    const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'non-error rejection')
    const text = `${e.message}\n${e.stack ?? ''}`
    if (isIgnorableWebFailure(text, navigator.userAgent)) return
    sent++
    // Still sent: a report from a crawler's JS runtime is tagged, not dropped, so it lands outside events_real.
    const robot = robotRuntimeReason(text, typeof document !== 'undefined' && typeof document.getRootNode === 'function')
    const robotContext: Record<string, string> = robot
      ? { robot_suspect: 'true', robot_reason: robot, ua: navigator.userAgent.slice(0, 160) }
      : {}
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Report-Key': KEY },
      body: JSON.stringify({
        kind: 'failure',
        platform: 'web',
        version: 'web',
        flow,
        message: e.message || e.name,
        stack: e.stack ?? '',
        context: { path: window.location.pathname, ...extra, ...robotContext },
      }),
      keepalive: true,
    }).catch(() => {})
  } catch {
    /* reporting must never throw */
  }
}

/**
 * For catch blocks around API calls: reports anything that is not an expected 4xx (validation, limits, not-found are the
 * user's doing and the server already answered them). Network errors are filtered by IGNORE; 5xx and code bugs are sent.
 */
export function reportUnexpectedWebFailure(flow: string, err: unknown, extra: Record<string, string> = {}) {
  const e = err as { name?: string; status?: number } | null
  if (e && e.name === 'ApiError' && typeof e.status === 'number' && e.status < 500) return
  reportWebFailure(flow, err, extra)
}

/** Mount once in the root layout. Catches uncaught errors and unhandled promise rejections. */
export default function WebFailureReporter() {
  useEffect(() => {
    const onError = (ev: ErrorEvent) => reportWebFailure('window.onerror', ev.error ?? ev.message)
    const onRejection = (ev: PromiseRejectionEvent) => reportWebFailure('unhandledrejection', ev.reason)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])
  return null
}
