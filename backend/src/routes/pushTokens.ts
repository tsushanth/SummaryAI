/**
 * Device tokens for push notifications (services/pushNotifications.ts, migration 047).
 *
 *   POST   /api/push-tokens  { token, platform? = "android" }  204. A token already stored for another account moves to this one.
 *   DELETE /api/push-tokens  { token }                         204. Only this account's row; an unknown token is not an error.
 *
 * Without migration 047 the store fails and both answer 503 PUSH_UNAVAILABLE (the app ignores it).
 */
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { AppError, Errors } from '../middleware/errorHandler.js';
import { supabaseAdmin } from '../lib/supabase.js';

const router = Router();

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

// FCM tokens are about 160 characters; allow headroom, never unbounded input.
const Token = z.string().trim().min(20).max(4096);
const Register = z.object({ token: Token, platform: z.enum(['android', 'web']).default('android') });
const Remove = z.object({ token: Token });

router.use(authenticate);

router.post('/', wrap(async (req, res) => {
  const parsed = Register.safeParse(req.body);
  if (!parsed.success) throw Errors.badRequest('Invalid push token');
  const { token, platform } = parsed.data;
  const { error } = await supabaseAdmin
    .from('push_tokens')
    .upsert({ token, user_id: req.user!.id, platform, updated_at: new Date().toISOString() }, { onConflict: 'token' });
  if (error) {
    console.error('[PushTokens] store failed:', error.message);
    throw new AppError(503, 'PUSH_UNAVAILABLE', 'Notifications are not available right now.');
  }
  res.status(204).end();
}));

router.delete('/', wrap(async (req, res) => {
  const parsed = Remove.safeParse(req.body);
  if (!parsed.success) throw Errors.badRequest('Invalid push token');
  const { error } = await supabaseAdmin.from('push_tokens').delete().eq('token', parsed.data.token).eq('user_id', req.user!.id);
  if (error) {
    console.error('[PushTokens] delete failed:', error.message);
    throw new AppError(503, 'PUSH_UNAVAILABLE', 'Notifications are not available right now.');
  }
  res.status(204).end();
}));

export default router;
