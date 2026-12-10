import { Request, Response } from 'express';
import { runChatbackFollowup } from '../../jobs/chatback-followup';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/chatback-followup
 *
 * Called by Supabase pg_cron every hour via pg_net.
 * Validates the shared secret then runs one chatback follow-up tick.
 */
export async function triggerChatbackFollowup(
  req: Request,
  res: Response,
): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('chatback-followup-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('chatback-followup-trigger: tick started');
    await runChatbackFollowup();
    logger.info('chatback-followup-trigger: tick complete');
  } catch (err) {
    logger.error('chatback-followup-trigger: tick error', { error: getErrorMessage(err) });
  }
}
