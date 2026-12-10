// Shared secret checks. Every check fails closed when its env var is empty.
import { createHash, timingSafeEqual } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from './logger';

export function safeEqual(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || !expected) return false;
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

function requireSecret(envName: string, provided: unknown, res: Response, next: NextFunction): void {
  const expected = process.env[envName] ?? '';
  if (!expected) {
    logger.error(`${envName} env var not set, request refused`);
    res.status(503).json({ success: false, error: 'Server misconfiguration' });
    return;
  }
  if (!safeEqual(provided, expected)) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }
  next();
}

/** Admin routes use x-admin-secret, scheduler triggers use x-scheduler-secret. */
export function requireApiSecret(req: Request, res: Response, next: NextFunction): void {
  const path = req.path.toLowerCase();
  // This route checks its own bearer key (NOSHOW_PLAN_API_KEY) in the handler.
  if (path === '/generate-noshow-plan') { next(); return; }
  if (path.startsWith('/scheduler/')) {
    requireSecret('SCHEDULER_SECRET', req.headers['x-scheduler-secret'], res, next);
    return;
  }
  requireSecret('ADMIN_SECRET', req.headers['x-admin-secret'], res, next);
}

/**
 * Provider webhooks and in-call tools: send WEBHOOK_SECRET as the x-webhook-secret
 * header, or as ?token= on the URL you configure at the provider.
 */
export function requireWebhookSecret(req: Request, res: Response, next: NextFunction): void {
  const path = req.path.toLowerCase();
  // These two check their own x-api-key (PAUSE_LEAD_API_KEY) in the handler.
  if (path === '/pause-lead' || path === '/resume-lead') { next(); return; }
  requireSecret('WEBHOOK_SECRET', req.headers['x-webhook-secret'] ?? req.query['token'], res, next);
}

/** True when a request-supplied id is safe to use as a file name. */
export function isSafeFileId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}
