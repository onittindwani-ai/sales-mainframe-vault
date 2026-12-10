import { Request, Response } from 'express';
import { processAppointmentSmsReminders } from '../../jobs/appointment-sms-reminder-scheduler';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * POST /api/scheduler/appointment-sms-reminders
 *
 * Called by Supabase pg_cron every 5 minutes via pg_net.
 * Sends two SMS reminders per booked appointment:
 *   - 24 hours before the appointment
 *   -  2 hours before the appointment
 *
 * One-way sends - no chatback or reply handling needed.
 */
export async function triggerAppointmentSmsReminders(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('appointment-sms-reminder-trigger: unauthorized', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    logger.info('appointment-sms-reminder-trigger: tick started');
    await processAppointmentSmsReminders();
    logger.info('appointment-sms-reminder-trigger: tick complete');
  } catch (err) {
    logger.error('appointment-sms-reminder-trigger: tick error', { error: getErrorMessage(err) });
  }
}
