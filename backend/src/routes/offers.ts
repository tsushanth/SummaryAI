/**
 * The win-back offer (services/winbackOffer.ts).
 *
 *   GET  /api/offers/winback          { success, eligible, offerTag: 'winback14', arm: 'offer'|'holdout', reason }
 *   POST /api/offers/winback/events   { event: offer_shown|offer_clicked|offer_accepted|offer_dismissed|purchase_failed, props? }: 204
 *
 * The app shows Google Play's offer tagged offerTag only when eligible is true.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { authenticate } from '../middleware/auth.js';
import { AppError, Errors } from '../middleware/errorHandler.js';
import { createLimiter } from '../services/activationEvents.js';
import { CLIENT_EVENTS, recordClientEvent, winbackEligibility, type ClientEvent } from '../services/winbackOffer.js';

const router = Router();
const limiter = createLimiter();
const HOUR_MS = 3_600_000;

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

router.use(authenticate);

router.get('/winback', wrap(async (req, res) => {
  const userId = req.user!.id;
  if (!limiter.take(`get:${userId}`, 1, 60, HOUR_MS)) throw new AppError(429, 'RATE_LIMITED', 'Too many requests. Try again later.');
  res.json({ success: true, ...(await winbackEligibility(userId)) });
}));

router.post('/winback/events', wrap(async (req, res) => {
  const userId = req.user!.id;
  const { event, props } = (req.body ?? {}) as { event?: unknown; props?: unknown };
  if (typeof event !== 'string' || !(CLIENT_EVENTS as readonly string[]).includes(event)) throw Errors.badRequest('Unknown event');
  if (limiter.take(`event:${userId}`, 1, 60, HOUR_MS)) {
    const meta = props && typeof props === 'object' && !Array.isArray(props) ? (props as Record<string, unknown>) : {};
    await recordClientEvent(userId, event as ClientEvent, JSON.stringify(meta).length <= 2000 ? meta : {});
  }
  res.status(204).end();
}));

export default router;
