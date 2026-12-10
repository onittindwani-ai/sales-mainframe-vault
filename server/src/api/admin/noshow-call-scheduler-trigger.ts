import { Request, Response } from 'express';
import { processNoshowCallsBatch } from '../../jobs/noshow-scheduler';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/noshow-calls
 *
 * Called by Supabase pg_cron every minute via pg_net.
 * Validates the shared secret then dispatches Ultravox calls for
 * any no-show follow-up call steps that are due right now.
 */
export async function triggerNoshowCallScheduler(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('noshow-call-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('noshow-call-trigger: tick started');
    await processNoshowCallsBatch();
    logger.info('noshow-call-trigger: tick complete');
  } catch (err) {
    logger.error('noshow-call-trigger: tick error', { error: getErrorMessage(err) });
  }
}
