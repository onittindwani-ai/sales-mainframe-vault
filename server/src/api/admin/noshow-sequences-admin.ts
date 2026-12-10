import { Request, Response } from 'express';
import { getAllNoshowAiPrompts, updateNoshowAiPrompt, listNoshowSequences } from '../../db/noshow-sequences';
import { generateNoshowSequences } from '../../services/noshow-sequence-generator';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── GET /api/noshow/prompts ───────────────────────────────────────────────────

export async function getNoshowPrompts(req: Request, res: Response): Promise<void> {
  try {
    const prompts = await getAllNoshowAiPrompts();
    res.json({ success: true, data: prompts });
  } catch (err) {
    logger.error('getNoshowPrompts failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── PUT /api/noshow/prompts/:type ─────────────────────────────────────────────

export async function updateNoshowPrompt(req: Request, res: Response): Promise<void> {
  const type = typeof req.params['type'] === 'string' ? req.params['type'] : '';
  const body = req.body as Record<string, unknown>;
  const promptTemplate = body['prompt_template'];

  if (!type) {
    res.status(400).json({ success: false, error: 'Missing type param' });
    return;
  }
  if (typeof promptTemplate !== 'string' || !promptTemplate.trim()) {
    res.status(400).json({ success: false, error: 'prompt_template is required and must be a string' });
    return;
  }

  try {
    await updateNoshowAiPrompt(type, promptTemplate);
    res.json({ success: true });
  } catch (err) {
    logger.error('updateNoshowPrompt failed', { type, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── GET /api/noshow/sequences ─────────────────────────────────────────────────

export async function getNoshowSequences(req: Request, res: Response): Promise<void> {
  const limit  = parseInt(String(req.query['limit'] ?? '50'), 10);
  const offset = parseInt(String(req.query['offset'] ?? '0'), 10);

  try {
    const sequences = await listNoshowSequences(limit, offset);
    res.json({ success: true, data: sequences, meta: { limit, offset, count: sequences.length } });
  } catch (err) {
    logger.error('getNoshowSequences failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── POST /api/noshow/sequences/:rowId/generate ────────────────────────────────

export async function generateNoshowSequenceForRow(req: Request, res: Response): Promise<void> {
  const rowId = typeof req.params['rowId'] === 'string' ? req.params['rowId'] : '';
  if (!rowId) {
    res.status(400).json({ success: false, error: 'Missing rowId param' });
    return;
  }

  // Fetch the no_show_followups row to get the lead_id
  const { data: nsfRow, error: nsfErr } = await supabase
    .from('no_show_followups')
    .select('lead_id, sms_generation_status, email_generation_status')
    .eq('id', rowId)
    .single();

  if (nsfErr || !nsfRow) {
    res.status(404).json({ success: false, error: 'no_show_followups row not found' });
    return;
  }

  const row = nsfRow as { lead_id: string; sms_generation_status: string | null; email_generation_status: string | null };

  if (!row.lead_id) {
    res.status(400).json({ success: false, error: 'Row has no lead_id' });
    return;
  }

  // Force regeneration: reset status first
  const forceRegen = req.query['force'] === 'true';
  if (forceRegen) {
    await supabase
      .from('no_show_followups')
      .update({ sms_generation_status: 'pending', email_generation_status: 'pending' })
      .eq('id', rowId);
  }

  try {
    const sequences = await generateNoshowSequences(rowId, row.lead_id);
    if (!sequences) {
      res.status(500).json({ success: false, error: 'Sequence generation failed - check logs' });
      return;
    }
    res.json({ success: true, data: sequences });
  } catch (err) {
    logger.error('generateNoshowSequenceForRow failed', { rowId, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
