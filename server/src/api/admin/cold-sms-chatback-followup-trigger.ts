import { Request, Response } from 'express';
import { runColdSmschatbackFollowup } from '../../jobs/cold-sms-chatback-followup';
import { logger } from '../../utils/logger';

const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function triggerColdSmsChatbackFollowup(req: Request, res: Response): Promise<void> {
  const provided = req.headers['x-scheduler-secret'] ?? '';
  if (!SCHEDULER_SECRET || provided !== SCHEDULER_SECRET) {
    logger.warn('cold-sms-chatback-followup-trigger: unauthorized', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  res.status(200).json({ success: true, triggered_at: new Date().toISOString() });

  try {
    await runColdSmschatbackFollowup();
  } catch (err) {
    logger.error('cold-sms-chatback-followup-trigger: error', { error: getErrorMessage(err) });
  }
}
