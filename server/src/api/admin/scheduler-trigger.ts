import { Request, Response } from 'express';
import { runScheduler } from '../../jobs/outreach-scheduler';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/run
 *
 * Called by Supabase pg_cron every minute via pg_net.
 * Validates the shared secret then fires one scheduler tick.
 */
export async function triggerScheduler(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('scheduler-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  // Respond immediately - pg_net is fire-and-forget so it doesn't wait for the body.
  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('scheduler-trigger: tick started (called by Supabase pg_cron)');
    await runScheduler();
    logger.info('scheduler-trigger: tick complete');
  } catch (err) {
    logger.error('scheduler-trigger: tick error', { error: getErrorMessage(err) });
  }
}
