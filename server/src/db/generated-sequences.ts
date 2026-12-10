import { supabase } from './client';
import { logger } from '../utils/logger';

export interface GeneratedSequence {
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
  sms_5: string | null;
  sms_6: string | null;
  sms_7: string | null;
  email_generation_status: string | null;
  sms_generation_status: string | null;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getGeneratedSequence(leadId: string): Promise<GeneratedSequence | null> {
  logger.debug('getGeneratedSequence', { leadId });
  const { data, error } = await supabase.rpc('mql_get_generated_sequence', {
    p_lead_id: leadId,
  });
  if (error) {
    logger.error('getGeneratedSequence failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row as GeneratedSequence;
}

export async function upsertGeneratedSequence(
  leadId: string,
  data: Partial<GeneratedSequence>,
): Promise<void> {
  logger.debug('upsertGeneratedSequence', { leadId });
  const { error } = await supabase.rpc('mql_upsert_generated_sequence', {
    p_lead_id: leadId,
    p_email1_subject: data.email1_subject ?? null,
    p_email1_body: data.email1_body ?? null,
    p_email2_subject: data.email2_subject ?? null,
    p_email2_body: data.email2_body ?? null,
    p_email3_subject: data.email3_subject ?? null,
    p_email3_body: data.email3_body ?? null,
    p_email4_subject: data.email4_subject ?? null,
    p_email4_body: data.email4_body ?? null,
    p_sms_1: data.sms_1 ?? null,
    p_sms_2: data.sms_2 ?? null,
    p_sms_3: data.sms_3 ?? null,
    p_sms_4: data.sms_4 ?? null,
    p_sms_5: data.sms_5 ?? null,
    p_sms_6: data.sms_6 ?? null,
    p_sms_7: data.sms_7 ?? null,
    p_email_generation_status: data.email_generation_status ?? null,
    p_sms_generation_status: data.sms_generation_status ?? null,
  });
  if (error) {
    logger.error('upsertGeneratedSequence failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}
