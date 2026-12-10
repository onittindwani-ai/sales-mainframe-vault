import { Request, Response } from 'express';
import { processClosedLostBatch } from '../../jobs/closed-lost-scheduler';
import { logger } from '../../utils/logger';

export async function triggerClosedLostScheduler(req: Request, res: Response): Promise<void> {
  try {
    await processClosedLostBatch();
    res.json({ success: true });
  } catch (err) {
    logger.error('triggerClosedLostScheduler failed', { err });
    res.status(500).json({ success: false, error: String(err) });
  }
}
