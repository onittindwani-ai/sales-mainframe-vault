import { Request, Response } from 'express';
import {
  getSmsSequences as fetchSmsSequences,
  updateSmsSequence as persistSmsSequence,
  getEmailSequences as fetchEmailSequences,
  updateEmailSequence as persistEmailSequence,
} from '../../db/mql-sequences';
import { logger } from '../../utils/logger';
import { cacheDel, CACHE_KEYS } from '../../utils/cache';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const SMS_VALID_KEYS = new Set([
  'text_1', 'text_2', 'text_3', 'text_4', 'text_5', 'text_6', 'text_7',
]);

const EMAIL_VALID_KEYS = new Set([
  'email_1', 'email_2', 'email_3', 'email_4', 'email_5', 'email_6', 'email_7',
]);

export async function getSmsSequences(req: Request, res: Response): Promise<void> {
  try {
    const data = await fetchSmsSequences();
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getSmsSequences handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function updateSmsSequence(req: Request, res: Response): Promise<void> {
  try {
    const body = req.body as Record<string, unknown>;
    const key = req.params['key'] ?? body['sequence_key'];
    const template = body['message_template'];

    if (typeof key !== 'string' || !SMS_VALID_KEYS.has(key)) {
      res.status(400).json({
        success: false,
        error: 'sequence_key must be one of: text_1 through text_7',
      });
      return;
    }

    if (typeof template !== 'string' || template.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'message_template is required and must be a non-empty string',
      });
      return;
    }

    const isActive = typeof body['is_active'] === 'boolean' ? body['is_active'] : undefined;
    const notes = typeof body['notes'] === 'string' ? body['notes'] : undefined;

    await persistSmsSequence(key, template, isActive, notes);
    await cacheDel(CACHE_KEYS.SMS_SEQS);
    res.json({ success: true, data: null });
  } catch (error: unknown) {
    logger.error('updateSmsSequence handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getEmailSequences(req: Request, res: Response): Promise<void> {
  try {
    const data = await fetchEmailSequences();
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getEmailSequences handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function updateEmailSequence(req: Request, res: Response): Promise<void> {
  try {
    const body = req.body as Record<string, unknown>;
    const key = req.params['key'] ?? body['sequence_key'];
    const campaignId = body['instantly_campaign_id'];

    if (typeof key !== 'string' || !EMAIL_VALID_KEYS.has(key)) {
      res.status(400).json({
        success: false,
        error: 'sequence_key must be one of: email_1 through email_7',
      });
      return;
    }

    if (typeof campaignId !== 'string' || campaignId.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'instantly_campaign_id is required and must be a non-empty string',
      });
      return;
    }

    const campaignName = typeof body['campaign_name'] === 'string' ? body['campaign_name'] : undefined;
    const isActive = typeof body['is_active'] === 'boolean' ? body['is_active'] : undefined;
    const notes = typeof body['notes'] === 'string' ? body['notes'] : undefined;

    await persistEmailSequence(key, campaignId, campaignName, isActive, notes);
    await cacheDel(CACHE_KEYS.EMAIL_SEQS);
    res.json({ success: true, data: null });
  } catch (error: unknown) {
    logger.error('updateEmailSequence handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
