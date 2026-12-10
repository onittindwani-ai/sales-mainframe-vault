import { supabase } from './client';
import { logger } from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export type ClosedLostAiPromptType = 'closed_lost_sms_sequence' | 'closed_lost_email_sequence';

export interface ClosedLostAiPromptRow {
  id: string;
  type: string;
  prompt_template: string;
  description: string | null;
  updated_at: string;
}

export interface ClosedLostGeneratedSequence {
  id: string;
  lead_id: string;
  email1_subject: string | null;
  email1_body: string | null;
  email2_subject: string | null;
  email2_body: string | null;
  email3_subject: string | null;
  email3_body: string | null;
  email4_subject: string | null;
  email4_body: string | null;
  sms_1: string | null;
  sms_2: string | null;
  sms_3: string | null;
  sms_4: string | null;
  email_generation_status: string | null;
  sms_generation_status: string | null;
  skip_reason: string | null;
  generated_at: string | null;
  created_at: string;
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Prompts ───────────────────────────────────────────────────────────────────

export async function getClosedLostAiPrompt(type: ClosedLostAiPromptType): Promise<string> {
  logger.debug('getClosedLostAiPrompt', { type });
  const { data, error } = await supabase
    .from('closed_lost_ai_prompts')
    .select('prompt_template')
    .eq('type', type)
    .single();
  if (error || !data) {
    logger.error('getClosedLostAiPrompt failed', { type, error });
    throw new Error(`getClosedLostAiPrompt failed: ${getErrorMessage(error ?? 'no row found')}`);
  }
  return (data as { prompt_template: string }).prompt_template ?? '';
}

export async function getAllClosedLostAiPrompts(): Promise<ClosedLostAiPromptRow[]> {
  logger.debug('getAllClosedLostAiPrompts');
  const { data, error } = await supabase
    .from('closed_lost_ai_prompts')
    .select('id, type, prompt_template, description, updated_at')
    .order('type');
  if (error) {
    logger.error('getAllClosedLostAiPrompts failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as ClosedLostAiPromptRow[]) ?? [];
}

export async function updateClosedLostAiPrompt(type: string, promptTemplate: string): Promise<void> {
  logger.debug('updateClosedLostAiPrompt', { type });
  const { error } = await supabase
    .from('closed_lost_ai_prompts')
    .update({ prompt_template: promptTemplate, updated_at: new Date().toISOString() })
    .eq('type', type);
  if (error) {
    logger.error('updateClosedLostAiPrompt failed', { type, error });
    throw new Error(getErrorMessage(error));
  }
}

// ── Generated Sequences ───────────────────────────────────────────────────────

export async function getClosedLostGeneratedSequence(
  leadId: string,
): Promise<ClosedLostGeneratedSequence | null> {
  logger.debug('getClosedLostGeneratedSequence', { leadId });
  const { data, error } = await supabase
    .from('closed_lost_generated_sequences')
    .select('*')
    .eq('lead_id', leadId)
    .single();
  if (error && error.code !== 'PGRST116') {
    logger.error('getClosedLostGeneratedSequence failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data) return null;
  return data as ClosedLostGeneratedSequence;
}

export interface UpsertClosedLostSequenceData {
  email1_subject?: string | null;
  email1_body?: string | null;
  email2_subject?: string | null;
  email2_body?: string | null;
  email3_subject?: string | null;
  email3_body?: string | null;
  email4_subject?: string | null;
  email4_body?: string | null;
  sms_1?: string | null;
  sms_2?: string | null;
  sms_3?: string | null;
  sms_4?: string | null;
  email_generation_status?: string | null;
  sms_generation_status?: string | null;
  skip_reason?: string | null;
  generated_at?: string | null;
}

export async function upsertClosedLostGeneratedSequence(
  leadId: string,
  data: UpsertClosedLostSequenceData,
): Promise<void> {
  logger.debug('upsertClosedLostGeneratedSequence', { leadId });
  const { error } = await supabase
    .from('closed_lost_generated_sequences')
    .upsert(
      {
        lead_id: leadId,
        updated_at: new Date().toISOString(),
        ...data,
      },
      { onConflict: 'lead_id' },
    );
  if (error) {
    logger.error('upsertClosedLostGeneratedSequence failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function markClosedLostSequenceSkipped(
  leadId: string,
  reason: string,
): Promise<void> {
  logger.debug('markClosedLostSequenceSkipped', { leadId, reason });
  const { error } = await supabase
    .from('closed_lost_generated_sequences')
    .upsert(
      {
        lead_id: leadId,
        email_generation_status: 'skipped',
        sms_generation_status: 'skipped',
        skip_reason: reason,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'lead_id' },
    );
  if (error) {
    logger.error('markClosedLostSequenceSkipped failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function getClosedLostGeneratedSequencesByFilter(
  leadId?: string,
  limit = 50,
  offset = 0,
): Promise<ClosedLostGeneratedSequence[]> {
  let query = supabase
    .from('closed_lost_generated_sequences')
    .select('*')
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);
  if (leadId) query = query.eq('lead_id', leadId);
  const { data, error } = await query;
  if (error) {
    logger.error('getClosedLostGeneratedSequencesByFilter failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as ClosedLostGeneratedSequence[]) ?? [];
}
