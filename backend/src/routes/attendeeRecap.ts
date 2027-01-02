/**
 * Attendee recap setting and opt-out (services/attendeeRecap.ts). PENDING OWNER APPROVAL (2026-12-28).
 *
 *   GET  /api/attendee-recap            -> { available, enabled }        (authenticated)
 *   PUT  /api/attendee-recap {enabled}  -> { available, enabled }        (404 while the switch is off for the account)
 *
 *   GET  /api/public/recap-unsubscribe/:token  -> small page with an Unsubscribe button (link scanners must not opt
 *                                                 people out by fetching the link)
 *   POST /api/public/recap-unsubscribe/:token  -> opts the address out of every MeetingMind recap (also the RFC 8058
 *                                                 one-click target of the List-Unsubscribe header)
 *
 * The opt-out routes work whether or not the switch is on, so a link in an email already sent keeps working.
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';

import { authenticate } from '../middleware/auth.js';
import { asyncHandler, Errors } from '../middleware/errorHandler.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { hasAttendeeRecap } from '../config/featureFlags.js';
import { verifyUnsubscribeToken } from '../services/attendeeRecap.js';

export const attendeeRecapUserRouter = Router();
export const recapUnsubscribeRouter = Router();

async function loadPreferences(userId: string): Promise<Record<string, unknown>> {
  const { data } = await supabaseAdmin.from('profiles').select('preferences').eq('id', userId).maybeSingle();
  return ((data as { preferences?: Record<string, unknown> } | null)?.preferences ?? {}) as Record<string, unknown>;
}

attendeeRecapUserRouter.get('/', authenticate, asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.id;
  if (!hasAttendeeRecap(userId)) return void res.json({ available: false, enabled: false });
  const prefs = await loadPreferences(userId);
  res.json({ available: true, enabled: prefs.attendee_recap === true });
}));

attendeeRecapUserRouter.put('/', authenticate, asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.id;
  if (!hasAttendeeRecap(userId)) throw Errors.notFound('Setting');
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  const preferences = { ...(await loadPreferences(userId)), attendee_recap: enabled };
  const { error } = await supabaseAdmin.from('profiles').update({ preferences }).eq('id', userId);
  if (error) throw Errors.internal('Failed to save preference');
  res.json({ available: true, enabled });
}));

const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>MeetingMind</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:48px auto;padding:0 16px;color:#111827;">${body}</body></html>`;

// PROPOSED PAGE TEXT (pending approval)
const CONFIRM_TEXT = 'Stop getting meeting recap emails from MeetingMind?';
const DONE_TEXT = "You're unsubscribed. You won't get meeting recap emails from MeetingMind again.";
const BAD_TEXT = 'This unsubscribe link is not valid.';

recapUnsubscribeRouter.get('/:token', (req: Request, res: Response) => {
  const hash = verifyUnsubscribeToken(req.params.token, process.env.ATTENDEE_RECAP_UNSUBSCRIBE_SECRET);
  res.setHeader('Cache-Control', 'no-store');
  if (!hash) return void res.status(404).type('html').send(page(`<p>${BAD_TEXT}</p>`));
  res.type('html').send(page(
    `<p style="font-size:17px;">${CONFIRM_TEXT}</p><form method="post"><button type="submit" style="background:#4f46e5;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer;">Unsubscribe</button></form>`,
  ));
});

recapUnsubscribeRouter.post('/:token', asyncHandler(async (req: Request, res: Response) => {
  const hash = verifyUnsubscribeToken(req.params.token, process.env.ATTENDEE_RECAP_UNSUBSCRIBE_SECRET);
  res.setHeader('Cache-Control', 'no-store');
  if (!hash) return void res.status(404).type('html').send(page(`<p>${BAD_TEXT}</p>`));
  const { error } = await supabaseAdmin.from('attendee_recap_optouts').upsert({ email_hash: hash }, { onConflict: 'email_hash', ignoreDuplicates: true });
  if (error) throw Errors.internal('Could not save. Please try again.');
  res.type('html').send(page(`<p style="font-size:17px;">${DONE_TEXT}</p>`));
}));
