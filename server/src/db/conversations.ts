import { supabase } from './client';
import { logger } from '../utils/logger';

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface ConversationRecord {
  id: string;
  lead_id: string;
  channel: string;
  messages: ConversationMessage[];
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function upsertConversation(
  leadId: string,
  channel: 'sms' | 'email',
  messages: ConversationMessage[],
): Promise<string> {
  logger.debug('upsertConversation', { leadId, channel, messageCount: messages.length });
  const { data, error } = await supabase.rpc('mql_upsert_conversation', {
    p_lead_id: leadId,
    p_channel: channel,
    p_messages: messages,
  });
  if (error) {
    logger.error('upsertConversation failed', { leadId, channel, error });
    throw new Error(getErrorMessage(error));
  }
  return data as string;
}

export async function getConversation(
  leadId: string,
  channel: 'sms' | 'email',
): Promise<ConversationRecord | null> {
  logger.debug('getConversation', { leadId, channel });
  const { data, error } = await supabase.rpc('mql_get_conversation', {
    p_lead_id: leadId,
    p_channel: channel,
  });
  if (error) {
    logger.error('getConversation failed', { leadId, channel, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  return Array.isArray(data)
    ? (data[0] as ConversationRecord)
    : (data as ConversationRecord);
}
