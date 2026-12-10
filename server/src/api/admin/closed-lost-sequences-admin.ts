import { Request, Response } from 'express';
import {
  getAllClosedLostAiPrompts,
  updateClosedLostAiPrompt,
  getClosedLostGeneratedSequencesByFilter,
  getClosedLostGeneratedSequence,
  upsertClosedLostGeneratedSequence,
} from '../../db/closed-lost-sequences';
import { generateClosedLostSequences } from '../../services/closed-lost-sequence-generator';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── GET /api/closed-lost/prompts ──────────────────────────────────────────────

export async function getClosedLostPrompts(req: Request, res: Response): Promise<void> {
  try {
    const prompts = await getAllClosedLostAiPrompts();
    res.json({ success: true, data: prompts });
  } catch (err) {
    logger.error('getClosedLostPrompts failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── PUT /api/closed-lost/prompts/:type ────────────────────────────────────────

export async function updateClosedLostPrompt(req: Request, res: Response): Promise<void> {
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
    await updateClosedLostAiPrompt(type, promptTemplate);
    res.json({ success: true });
  } catch (err) {
    logger.error('updateClosedLostPrompt failed', { type, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── GET /api/closed-lost/sequences ───────────────────────────────────────────

export async function getClosedLostGeneratedSequences(req: Request, res: Response): Promise<void> {
  const rawLeadId = req.query['leadId'];
  const leadId = typeof rawLeadId === 'string' ? rawLeadId : undefined;
  const limit  = parseInt(String(req.query['limit'] ?? '50'), 10);
  const offset = parseInt(String(req.query['offset'] ?? '0'), 10);

  try {
    const sequences = await getClosedLostGeneratedSequencesByFilter(leadId, limit, offset);
    res.json({ success: true, data: sequences, meta: { limit, offset, count: sequences.length } });
  } catch (err) {
    logger.error('getClosedLostGeneratedSequences failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── POST /api/closed-lost/sequences/:leadId/regenerate ────────────────────────

export async function regenerateClosedLostSequence(req: Request, res: Response): Promise<void> {
  const leadId = typeof req.params['leadId'] === 'string' ? req.params['leadId'] : '';
  if (!leadId) {
    res.status(400).json({ success: false, error: 'Missing leadId param' });
    return;
  }

  try {
    // Clear existing sequence so generator runs fresh
    await upsertClosedLostGeneratedSequence(leadId, {
      email_generation_status: 'pending',
      sms_generation_status:   'pending',
      skip_reason:             null,
    });

    // Fetch lead row
    const { data: leadData, error: leadErr } = await supabase
      .from('leads')
      .select('id, contact_name, email, company_name, hubspot_contact_vid, hubspotContactSummary, cl_deal_lost_reason, cl_deal_name, cl_last_name, cl_close_date, cl_rep_name, cl_latest_traffic_source')
      .eq('id', leadId)
      .single();

    if (leadErr || !leadData) {
      res.status(404).json({ success: false, error: 'Lead not found' });
      return;
    }

    const sequences = await generateClosedLostSequences(leadData as Parameters<typeof generateClosedLostSequences>[0]);

    if (!sequences) {
      res.json({ success: true, skipped: true, message: 'Lead was skipped by AI (not a target business or similar)' });
      return;
    }

    const freshSequence = await getClosedLostGeneratedSequence(leadId);
    res.json({ success: true, data: freshSequence });
  } catch (err) {
    logger.error('regenerateClosedLostSequence failed', { leadId, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
