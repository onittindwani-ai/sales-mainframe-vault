import { Request, Response } from 'express';
import { runDbCleanup } from '../../jobs/db-cleanup';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/db-cleanup
 *
 * Called by Supabase pg_cron every 15 days at 3am via pg_net.
 * Validates the shared secret then runs one db-cleanup cycle.
 */
export async function triggerDbCleanup(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('db-cleanup-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  // Respond immediately - pg_net is fire-and-forget
  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('db-cleanup-trigger: tick started (called by Supabase pg_cron)');
    await runDbCleanup();
    logger.info('db-cleanup-trigger: tick complete');
  } catch (err) {
    logger.error('db-cleanup-trigger: tick error', { error: getErrorMessage(err) });
  }
}
