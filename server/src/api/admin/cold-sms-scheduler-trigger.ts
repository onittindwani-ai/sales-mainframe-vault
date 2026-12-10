import { Request, Response } from 'express';
import { processColdSmsOutreach } from '../../jobs/cold-sms-scheduler';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/cold-sms-run
 *
 * Called by Supabase pg_cron every minute via pg_net.
 * Validates the shared secret then fires one cold SMS scheduler tick.
 */
export async function triggerColdSmsScheduler(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('cold-sms-scheduler-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  // Respond immediately - pg_net is fire-and-forget so it doesn't wait for the body.
  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('cold-sms-scheduler-trigger: tick started (called by Supabase pg_cron)');
    await processColdSmsOutreach();
    logger.info('cold-sms-scheduler-trigger: tick complete');
  } catch (err) {
    logger.error('cold-sms-scheduler-trigger: tick error', { error: getErrorMessage(err) });
  }
}
