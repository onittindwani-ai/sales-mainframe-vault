import { Request, Response } from 'express';
import {
  getColdSmsSequences,
  updateColdSmsSequence,
} from '../../db/cold-sms-sequences';
import { logger } from '../../utils/logger';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * GET /api/cold-sms/sequences
 * Returns all cold SMS sequence templates.
 */
export async function getColdSmsSequencesHandler(
  _req: Request,
  res: Response,
): Promise<void> {
  try {
    const sequences = await getColdSmsSequences();
    res.json({ success: true, data: sequences });
  } catch (err) {
    logger.error('getColdSmsSequencesHandler failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

/**
 * PUT /api/cold-sms/sequences/:key
 * Updates sub_messages, is_active, and notes for a given sequence key.
 */
export async function updateColdSmsSequenceHandler(
  req: Request,
  res: Response,
): Promise<void> {
  const rawKey = req.params['key'];
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (!key) {
    res.status(400).json({ success: false, error: 'Missing sequence key' });
    return;
  }

  const { sub_messages, is_active, notes } = req.body as {
    sub_messages?: Record<string, string>;
    is_active?: boolean;
    notes?: string | null;
  };

  if (!sub_messages || typeof is_active !== 'boolean') {
    res
      .status(400)
      .json({ success: false, error: 'sub_messages and is_active are required' });
    return;
  }

  try {
    await updateColdSmsSequence(key, sub_messages, is_active, notes ?? null);
    res.json({ success: true });
  } catch (err) {
    logger.error('updateColdSmsSequenceHandler failed', { key, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
