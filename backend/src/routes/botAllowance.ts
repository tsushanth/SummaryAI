/**
 * The meeting-bot allowance as the app shows it, the plan purchase, and the app's step counts.
 *
 *   GET  /api/bot-allowance            what to show: the switches for this account, minutes used and left, reset date
 *   POST /api/bot-allowance/purchase   { purchase_token, product_id }: checked with Google, then the same body as GET
 *   POST /api/bot-allowance/events     { name, step, props }: 204
 *
 * With both switches off GET answers { enabled: false, next_meeting_prompt: false } and reads nothing.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { AppError, Errors } from '../middleware/errorHandler.js';
import { hasBotPlanOffer, hasNextMeetingPrompt } from '../config/featureFlags.js';
import { botMonthlyCapMinutes, botPlanCapMinutes, checkBotMonthlyCap } from '../services/botUsageCap.js';
import { PLAN_PRODUCT_ID, verifyPlanPurchase } from '../services/botPlan.js';
import { ALWAYS_COUNTED, isClientBotStep, trackBotStep } from '../services/botEvents.js';
import { createLimiter } from '../services/activationEvents.js';

const router = Router();
const limiter = createLimiter();
const HOUR_MS = 3_600_000;

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

async function allowance(userId: string): Promise<Record<string, unknown>> {
  const enabled = hasBotPlanOffer(userId);
  const prompt = hasNextMeetingPrompt(userId);
  if (!enabled && !prompt) return { enabled: false, next_meeting_prompt: false };
  const d = await checkBotMonthlyCap(userId);
  // Without the real numbers nothing is offered: better quiet than wrong.
  if (d.reason === 'lookup_failed') return { enabled: false, next_meeting_prompt: false };
  return {
    enabled,
    next_meeting_prompt: prompt,
    tier: d.tier,
    used_minutes: d.usedMinutes,
    limit_minutes: d.tier === 'unlimited' ? null : d.capMinutes,
    remaining_minutes: d.remainingMinutes,
    resets_at: d.resetsAt,
    free_minutes: botMonthlyCapMinutes(),
    plan_minutes: botPlanCapMinutes(),
    product_id: PLAN_PRODUCT_ID,
  };
}

router.use(authenticate);

router.get('/', wrap(async (req, res) => {
  res.json(await allowance(req.user!.id));
}));

const PurchaseSchema = z.object({ purchase_token: z.string().min(20).max(4096), product_id: z.string().min(1).max(100) });

// Answers with the switch off too: somebody who paid must get what they paid for.
router.post('/purchase', wrap(async (req, res) => {
  const userId = req.user!.id;
  const body = PurchaseSchema.safeParse(req.body);
  if (!body.success) throw Errors.badRequest('Invalid request body');
  if (!limiter.take(`buy:${userId}`, 1, 30, HOUR_MS)) throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.');
  await verifyPlanPurchase(userId, body.data.purchase_token, body.data.product_id);
  res.json(await allowance(userId));
}));

router.post('/events', wrap(async (req, res) => {
  const userId = req.user!.id;
  const { name, step, props } = (req.body ?? {}) as { name?: unknown; step?: unknown; props?: unknown };
  if (!isClientBotStep(name, step)) throw Errors.badRequest('Unknown event');
  const on = ALWAYS_COUNTED.has(name) || (name === 'bot_plan_step' ? hasBotPlanOffer(userId) : hasNextMeetingPrompt(userId));
  if (on && limiter.take(`event:${userId}`, 1, 120, HOUR_MS)) {
    await trackBotStep(name, step as string, userId, props && typeof props === 'object' ? (props as Record<string, unknown>) : {});
  }
  res.status(204).end();
}));

export default router;
