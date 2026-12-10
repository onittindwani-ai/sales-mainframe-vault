import { supabase } from './client';
import { logger } from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export type NoshowAiPromptType = 'noshow_sms_sequence' | 'noshow_email_sequence' | 'noshow_voicemail_sequence';

export interface NoshowAiPromptRow {
  id: string;
  type: string;
  prompt_template: string;
  description: string | null;
  updated_at: string;
}

export interface NoshowGeneratedSequences {
  sms_1: string | null;
  sms_2: string | null;
  sms_3: string | null;
  email1_subject: string | null;
  email1_body: string | null;
  email2_subject: string | null;
  email2_body: string | null;
  email3_subject: string | null;
  email3_body: string | null;
  voicemail_1_text: string | null;
  voicemail_2_text: string | null;
  sms_generation_status: string | null;
  email_generation_status: string | null;
  sequences_generated_at: string | null;
  instantly_enrolled: boolean | null;
}

export interface UpsertNoshowSequenceData {
  sms_1?: string | null;
  sms_2?: string | null;
  sms_3?: string | null;
  email1_subject?: string | null;
  email1_body?: string | null;
  email2_subject?: string | null;
  email2_body?: string | null;
  email3_subject?: string | null;
  email3_body?: string | null;
  voicemail_1_text?: string | null;
  voicemail_2_text?: string | null;
  sms_generation_status?: string | null;
  email_generation_status?: string | null;
  sequences_generated_at?: string | null;
  instantly_enrolled?: boolean | null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Prompts ───────────────────────────────────────────────────────────────────

export async function getNoshowAiPrompt(type: NoshowAiPromptType): Promise<string> {
  logger.debug('getNoshowAiPrompt', { type });
  const { data, error } = await supabase
    .from('no_show_ai_prompts')
    .select('prompt_template')
    .eq('type', type)
    .single();
  if (error || !data) {
    logger.error('getNoshowAiPrompt failed', { type, error });
    throw new Error(`getNoshowAiPrompt failed: ${getErrorMessage(error ?? 'no row found')}`);
  }
  return (data as { prompt_template: string }).prompt_template ?? '';
}

export async function getAllNoshowAiPrompts(): Promise<NoshowAiPromptRow[]> {
  logger.debug('getAllNoshowAiPrompts');
  const { data, error } = await supabase
    .from('no_show_ai_prompts')
    .select('id, type, prompt_template, description, updated_at')
    .order('type');
  if (error) {
    logger.error('getAllNoshowAiPrompts failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as NoshowAiPromptRow[]) ?? [];
}

export async function updateNoshowAiPrompt(type: string, promptTemplate: string): Promise<void> {
  logger.debug('updateNoshowAiPrompt', { type });
  const { error } = await supabase
    .from('no_show_ai_prompts')
    .update({ prompt_template: promptTemplate, updated_at: new Date().toISOString() })
    .eq('type', type);
  if (error) {
    logger.error('updateNoshowAiPrompt failed', { type, error });
    throw new Error(getErrorMessage(error));
  }
}

// ── Generated Sequences (stored on the no_show_followups row itself) ──────────

export async function getNoshowFollowupSequences(
  rowId: string,
): Promise<NoshowGeneratedSequences | null> {
  logger.debug('getNoshowFollowupSequences', { rowId });
  const { data, error } = await supabase
    .from('no_show_followups')
    .select(
      'sms_1, sms_2, sms_3, email1_subject, email1_body, email2_subject, email2_body, email3_subject, email3_body, voicemail_1_text, voicemail_2_text, sms_generation_status, email_generation_status, sequences_generated_at, instantly_enrolled',
    )
    .eq('id', rowId)
    .single();
  if (error) {
    logger.error('getNoshowFollowupSequences failed', { rowId, error });
    if (error.code === 'PGRST116') return null;
    throw new Error(getErrorMessage(error));
  }
  return data as NoshowGeneratedSequences;
}

export async function updateNoshowFollowupSequences(
  rowId: string,
  data: UpsertNoshowSequenceData,
): Promise<void> {
  logger.debug('updateNoshowFollowupSequences', { rowId });
  const { error } = await supabase
    .from('no_show_followups')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', rowId);
  if (error) {
    logger.error('updateNoshowFollowupSequences failed', { rowId, error });
    throw new Error(getErrorMessage(error));
  }
}

// ── Admin list view (join with leads for context) ─────────────────────────────

export async function listNoshowSequences(
  limit = 50,
  offset = 0,
): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabase
    .from('no_show_followups')
    .select(
      'id, lead_id, sms_generation_status, email_generation_status, sequences_generated_at, instantly_enrolled, sms_1, sms_2, sms_3, email1_subject, email2_subject, email3_subject, created_at',
    )
    .not('sms_generation_status', 'is', null)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) {
    logger.error('listNoshowSequences failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as Record<string, unknown>[]) ?? [];
}
