import { Request, Response } from 'express';
import { processNoshowFollowups } from '../../services/noshow-followup';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/noshow-followup
 *
 * Called by Supabase pg_cron every hour via pg_net.
 * Validates the shared secret then runs one noshow follow-up tick.
 */
export async function triggerNoshowFollowup(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('noshow-followup-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  // Respond immediately - pg_net is fire-and-forget
  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('noshow-followup-trigger: tick started (called by Supabase pg_cron)');
    await processNoshowFollowups();
    logger.info('noshow-followup-trigger: tick complete');
  } catch (err) {
    logger.error('noshow-followup-trigger: tick error', { error: getErrorMessage(err) });
  }
}
