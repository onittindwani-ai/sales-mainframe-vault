import { Request, Response } from 'express';
import { processClosedLostChatbackBatch } from '../../jobs/closed-lost-chatback-followup';
import { logger } from '../../utils/logger';

export async function triggerClosedLostChatbackFollowup(req: Request, res: Response): Promise<void> {
  try {
    await processClosedLostChatbackBatch();
    res.json({ success: true });
  } catch (err) {
    logger.error('triggerClosedLostChatbackFollowup failed', { err });
    res.status(500).json({ success: false, error: String(err) });
  }
}
