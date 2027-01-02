/**
 * The ONE place that reports server errors to the app-failure-reporter (kind backend_error).
 *
 * - Every response with status >= 500 is reported once, when it finishes (or the connection closes): the ones route handlers
 *   send directly with res.status(5xx).json(...) (Stripe/RevenueCat/Twilio webhooks, subscriptions, users, attribution...) and
 *   the ones errorHandler answers for a thrown error. errorHandler does not report; it leaves the error on res.locals[ROUTE_ERROR]
 *   so the report carries its class, message and stack.
 * - flow is "<METHOD> <route template>" ("POST /v1/recordings/:id/retry"): the template is captured when Express dispatches the
 *   matched route (installRouteTemplateCapture). A request that matched no route falls back to the path with ids normalised.
 * - message is "HTTP <status>: <ErrorClass>: <first line of the error message, at most 200 chars>"; context is { status }.
 * - Never the query string, headers or body. A handler that reports a 5xx itself sets res.locals[REPORTED] = true to skip this.
 */
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { reportBackendError } from '../lib/failureReporter.js';

export const REPORTED = Symbol.for('mm.backendErrorReported');
/** The error errorHandler answered for. Read by the finish hook. */
export const ROUTE_ERROR = Symbol.for('mm.routeError');
const ROUTE_TEMPLATE = Symbol.for('mm.routeTemplate');
const HOOKED = Symbol.for('mm.serverErrorHooked');

const MAX_MESSAGE = 200;
const MAX_STACK = 4000;

export function normalizePath(path: string): string {
  return path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id')
    .replace(/\/\d{3,}(?=\/|$)/g, '/:id')
    .replace(/(\/shares\/)[^/]+/, '$1[redacted]');
}

let installed = false;
/**
 * Remembers the matched route's template on the request (req.baseUrl is the router's mount path at that moment; it is reset
 * once an error travels back up to the app-level errorHandler, so it cannot be read later). Idempotent.
 */
export function installRouteTemplateCapture(): void {
  if (installed) return;
  installed = true;
  const proto = (express as unknown as { Route?: { prototype?: Record<string, unknown> } }).Route?.prototype;
  const original = proto?.dispatch;
  if (!proto || typeof original !== 'function') return;
  proto.dispatch = function dispatch(this: { path?: unknown }, req: Request, ...rest: unknown[]) {
    try {
      if (typeof this.path === 'string') {
        (req as unknown as Record<symbol, string>)[ROUTE_TEMPLATE] = `${normalizePath(req.baseUrl || '')}${this.path}`;
      }
    } catch { /* never breaks routing */ }
    return (original as (...a: unknown[]) => unknown).call(this, req, ...rest);
  };
}

/** The matched route template, or the normalised path when no route matched. Never a query string. */
export function routePath(req: Request): string {
  const template = (req as unknown as Record<symbol, unknown>)[ROUTE_TEMPLATE];
  let path = typeof template === 'string' && template
    ? template
    : normalizePath(((req.originalUrl || req.url || req.path || '').split('?')[0]) ?? '');
  if (path.length > 1) path = path.replace(/\/+$/, '') || '/';
  return path || '/';
}

/** "<METHOD> <route template>". */
export function routeFlow(req: Request): string {
  return `${req.method} ${routePath(req)}`;
}

/** "HTTP <status>: <ErrorClass>: <first line, clipped>", with the server stack (clipped). */
export function serverErrorFor(status: number, err?: unknown): Error {
  let name = 'ServerErrorResponse';
  let first = `route answered ${status}`;
  let stack = '';
  if (err !== undefined && err !== null) {
    const e = err instanceof Error ? err : new Error(String(err));
    name = e.name || e.constructor?.name || 'Error';
    first = String(e.message ?? '').split('\n')[0]?.trim() || '(no message)';
    if (first.length > MAX_MESSAGE) first = `${first.slice(0, MAX_MESSAGE)}...`;
    stack = (e.stack ?? '').slice(0, MAX_STACK);
  }
  const out = new Error(`HTTP ${status}: ${name}: ${first}`);
  out.stack = stack;
  return out;
}

function locals(res: Response): Record<symbol, unknown> {
  return (res.locals ?? {}) as Record<symbol, unknown>;
}

/** Report this request's server error now, once. Used by the finish hook and by errorHandler when headers were already sent. */
export function reportRequestError(req: Request, res: Response, err: unknown, status: number): void {
  try {
    if (status < 500 || locals(res)[REPORTED]) return;
    if (res.locals) locals(res)[REPORTED] = true;
    reportBackendError({ method: req.method, path: routePath(req), user: req.user }, serverErrorFor(status, err), status);
  } catch { /* never throws */ }
}

export function serverErrorReporter(req: Request, res: Response, next: NextFunction): void {
  const r = res as unknown as Record<symbol, unknown>;
  if (!r[HOOKED]) {
    r[HOOKED] = true;
    const onDone = () => {
      try {
        // 'close' without 'finish' (client went away) still counts when a 5xx had been set.
        if (res.statusCode < 500) return;
        reportRequestError(req, res, locals(res)[ROUTE_ERROR], res.statusCode);
      } catch { /* never throws */ }
    };
    res.on('finish', onDone);
    res.on('close', onDone);
  }
  next();
}
