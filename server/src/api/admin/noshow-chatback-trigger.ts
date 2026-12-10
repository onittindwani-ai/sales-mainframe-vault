import { Request, Response } from 'express';
import { processNoshowChatbackBatch } from '../../jobs/noshow-chatback-followup';
import { logger } from '../../utils/logger';

export async function triggerNoshowChatbackFollowup(req: Request, res: Response): Promise<void> {
  try {
    await processNoshowChatbackBatch();
    res.json({ success: true });
  } catch (err) {
    logger.error('triggerNoshowChatbackFollowup failed', { err });
    res.status(500).json({ success: false, error: String(err) });
  }
}
