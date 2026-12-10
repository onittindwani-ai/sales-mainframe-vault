import { supabase } from './client';
import { logger } from '../utils/logger';

export interface SmsSequence {
  id: string;
  sequence_key: string;
  message_template: string;
  is_active: boolean;
  notes: string | null;
  updated_at: string;
}

export interface EmailSequence {
  id: string;
  sequence_key: string;
  instantly_campaign_id: string | null;
  campaign_name: string | null;
  is_active: boolean;
  notes: string | null;
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getSmsSequences(): Promise<SmsSequence[]> {
  logger.debug('getSmsSequences');
  const { data, error } = await supabase.rpc('mql_get_sms_sequences', {});
  if (error) {
    logger.error('getSmsSequences failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as SmsSequence[]) ?? [];
}

export async function getEmailSequences(): Promise<EmailSequence[]> {
  logger.debug('getEmailSequences');
  const { data, error } = await supabase.rpc('mql_get_email_sequences', {});
  if (error) {
    logger.error('getEmailSequences failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as EmailSequence[]) ?? [];
}

export async function getSmsSequenceByKey(
  key: string,
): Promise<SmsSequence | null> {
  logger.debug('getSmsSequenceByKey', { key });
  const sequences = await getSmsSequences();
  return sequences.find((s) => s.sequence_key === key) ?? null;
}

export async function getEmailSequenceByKey(
  key: string,
): Promise<EmailSequence | null> {
  logger.debug('getEmailSequenceByKey', { key });
  const sequences = await getEmailSequences();
  return sequences.find((s) => s.sequence_key === key) ?? null;
}

export async function updateSmsSequence(
  key: string,
  template: string,
  isActive?: boolean,
  notes?: string,
): Promise<void> {
  logger.debug('updateSmsSequence', { key });
  const params: Record<string, unknown> = {
    p_sequence_key: key,
    p_message_template: template,
  };
  if (isActive !== undefined) params['p_is_active'] = isActive;
  if (notes !== undefined) params['p_notes'] = notes;

  const { error } = await supabase.rpc('mql_update_sms_sequence', params);
  if (error) {
    logger.error('updateSmsSequence failed', { key, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function getEmailCampaignByLeadType(
  leadType: string,
): Promise<{ instantly_campaign_id: string | null; campaign_name: string | null } | null> {
  logger.debug('getEmailCampaignByLeadType', { leadType });
  const { data, error } = await supabase.rpc('mql_get_email_campaign_by_lead_type', {
    p_lead_type: leadType,
  });
  if (error) {
    logger.error('getEmailCampaignByLeadType failed', { leadType, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return row as { instantly_campaign_id: string | null; campaign_name: string | null };
}

export async function updateEmailSequence(
  key: string,
  campaignId: string,
  campaignName?: string,
  isActive?: boolean,
  notes?: string,
  leadType?: string,
): Promise<void> {
  logger.debug('updateEmailSequence', { key, leadType });
  const params: Record<string, unknown> = {
    p_sequence_key: key,
    p_instantly_campaign_id: campaignId,
  };
  if (campaignName !== undefined) params['p_campaign_name'] = campaignName;
  if (isActive !== undefined) params['p_is_active'] = isActive;
  if (notes !== undefined) params['p_notes'] = notes;
  if (leadType !== undefined) params['p_lead_type'] = leadType;

  const { error } = await supabase.rpc('mql_update_email_sequence', params);
  if (error) {
    logger.error('updateEmailSequence failed', { key, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function updateEmailCampaignByLeadType(
  leadType: string,
  campaignId: string,
  campaignName?: string,
): Promise<void> {
  logger.debug('updateEmailCampaignByLeadType', { leadType });
  const params: Record<string, unknown> = {
    p_lead_type: leadType,
    p_instantly_campaign_id: campaignId,
  };
  if (campaignName !== undefined) params['p_campaign_name'] = campaignName;

  const { error } = await supabase.rpc('mql_update_email_campaign_by_lead_type', params);
  if (error) {
    logger.error('updateEmailCampaignByLeadType failed', { leadType, error });
    throw new Error(getErrorMessage(error));
  }
}
