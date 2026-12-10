import { supabase } from '../db/client';
import { sendSms } from './sms';
import { logger } from '../utils/logger';
import { REP_NAME } from './business-config';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function getFirstName(contactName: string | null): string {
  return (contactName ?? '').trim().split(/\s+/)[0] ?? 'there';
}

const FOLLOW_UP_MESSAGES: Record<1 | 2 | 3, (firstName: string) => string> = {
  1: (fn) =>
    `Hey ${fn}, just checking in — did my last message reach you okay? No rush at all, just want to make sure it didn't get buried!\n\n${REP_NAME}`,
  2: (fn) =>
    `Still here whenever you're ready, ${fn} — no pressure at all. Happy to chat when the timing's right.\n\n${REP_NAME}`,
  3: (_fn) =>
    `Last one from me for now — if this isn't the right time, no worries at all. I'll be here whenever you want to pick things back up!\n\n${REP_NAME}`,
};

/**
 * Activate noshow chatback follow-up cadence after we send an outbound noshow chatback reply.
 * Call this any time we send an AI reply to a no-show lead's inbound message.
 */
export async function setNoshowChatbackActive(leadId: string): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({
      ns_chatback_followup_active: true,
      ns_chatback_last_outbound_at: new Date().toISOString(),
      ns_chatback_followup_count: 0,
    })
    .eq('id', leadId);
  if (error) logger.error('setNoshowChatbackActive failed', { leadId, error });
  else logger.info('setNoshowChatbackActive: activated', { leadId });
}

/**
 * Deactivate noshow chatback follow-up - called when lead replies.
 */
export async function deactivateNoshowChatback(leadId: string): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({ ns_chatback_followup_active: false, ns_chatback_followup_count: 0 })
    .eq('id', leadId);
  if (error) logger.error('deactivateNoshowChatback failed', { leadId, error });
}

export interface NoshowChatbackLead {
  id: string;
  contact_name: string | null;
  phone: string | null;
  ns_chatback_last_outbound_at: string | null;
  ns_chatback_followup_count: number;
}

/**
 * Send noshow chatback follow-up #1, #2, or #3 via SMS and update the DB counter.
 */
export async function sendNoshowChatbackFollowUp(
  lead: NoshowChatbackLead,
  followUpNumber: 1 | 2 | 3,
): Promise<void> {
  if (!lead.phone) {
    logger.warn('sendNoshowChatbackFollowUp: no phone, skipping', { leadId: lead.id });
    return;
  }

  const firstName = getFirstName(lead.contact_name);
  const message = FOLLOW_UP_MESSAGES[followUpNumber](firstName);

  const smsLead = {
    id: lead.id,
    phone: lead.phone,
    contact_name: lead.contact_name,
  } as Parameters<typeof sendSms>[0];

  try {
    await sendSms(smsLead, message);
    logger.info('sendNoshowChatbackFollowUp: SMS sent', { leadId: lead.id, followUpNumber });
  } catch (err) {
    logger.error('sendNoshowChatbackFollowUp: sendSms failed', {
      leadId: lead.id, followUpNumber, error: getErrorMessage(err),
    });
    throw err;
  }

  const isLast = followUpNumber === 3;
  const { error } = await supabase
    .from('leads')
    .update({
      ns_chatback_followup_count: followUpNumber,
      ns_chatback_last_followup_at: new Date().toISOString(),
      ...(isLast ? { ns_chatback_followup_active: false } : {}),
    })
    .eq('id', lead.id);

  if (error) {
    logger.error('sendNoshowChatbackFollowUp: DB update failed', { leadId: lead.id, error });
  }
}
