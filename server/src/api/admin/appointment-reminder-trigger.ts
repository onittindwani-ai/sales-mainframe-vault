import { Request, Response } from 'express';
import { processAppointmentReminders } from '../../jobs/appointment-reminder-scheduler';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/appointment-reminders
 *
 * Called by Supabase pg_cron every 5 minutes via pg_net.
 * Finds appointments within the T-24h window and adds leads to the
 * appointment reminder Instantly campaign.
 */
export async function triggerAppointmentReminders(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('appointment-reminder-trigger: unauthorized attempt', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  // Respond immediately - pg_net is fire-and-forget
  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('appointment-reminder-trigger: tick started (called by Supabase pg_cron)');
    await processAppointmentReminders();
    logger.info('appointment-reminder-trigger: tick complete');
  } catch (err) {
    logger.error('appointment-reminder-trigger: tick error', { error: getErrorMessage(err) });
  }
}
