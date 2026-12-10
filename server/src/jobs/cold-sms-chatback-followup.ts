import { supabase } from '../db/client';
import { sendColdSms } from '../services/cold-sms';
import { enrollColdLeadInInstantly } from '../services/cold-sms-instantly';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';
import { coldLog } from '../utils/cold-leads-logger';
import { REP_NAME } from '../config/business';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function getFirstName(contactName: string | null): string {
  return (contactName ?? '').trim().split(/\s+/)[0] ?? 'there';
}

// ─── Follow-up message templates ─────────────────────────────────────────────
// Signed with REP_NAME - consistent with the cold SMS persona

const FOLLOW_UP_MESSAGES: Record<1 | 2 | 3, (firstName: string) => string> = {
  1: (fn) =>
    `Hey ${fn}, just checking in — did my last message reach you okay? No rush at all, just want to make sure it didn't get buried!\n\n${REP_NAME}`,
  2: (fn) =>
    `Still here whenever you're ready, ${fn} — no pressure at all. Happy to chat when the timing's right.\n\n${REP_NAME}`,
  3: (_fn) =>
    `Last one from me for now — if this isn't the right time, no worries at all. I'll be here whenever you want to pick things back up!\n\n${REP_NAME}`,
};

// ─── Timing thresholds (from cold_sms_chatback_last_outbound_at) ──────────────
// Steady 24h → 48h → 72h spread - doesn't pile up if a tick is missed

const FOLLOWUP_1_MS = 24 * 60 * 60 * 1000;
const FOLLOWUP_2_MS = 48 * 60 * 60 * 1000;
const FOLLOWUP_3_MS = 72 * 60 * 60 * 1000;
const MAX_AGE_MS    = 80 * 60 * 60 * 1000;

interface ColdFollowupLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  cold_sms_chatback_last_outbound_at: string | null;
  cold_sms_chatback_followup_count: number;
  appointment_booked_for: string | null;
}

async function processOneColdFollowupLead(lead: ColdFollowupLead): Promise<void> {
  if (!lead.cold_sms_chatback_last_outbound_at) return;

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('cold-sms-chatback: lead has future booking, skipping', { leadId: lead.id });
    return;
  }

  const elapsed    = Date.now() - new Date(lead.cold_sms_chatback_last_outbound_at).getTime();
  const followCount = lead.cold_sms_chatback_followup_count ?? 0;

  let followUpNumber: 1 | 2 | 3 | null = null;
  if      (followCount === 0 && elapsed >= FOLLOWUP_1_MS) followUpNumber = 1;
  else if (followCount === 1 && elapsed >= FOLLOWUP_2_MS) followUpNumber = 2;
  else if (followCount === 2 && elapsed >= FOLLOWUP_3_MS) followUpNumber = 3;

  if (!followUpNumber) return; // not due yet

  const firstName = getFirstName(lead.contact_name);
  const message   = FOLLOW_UP_MESSAGES[followUpNumber](firstName);

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'sms_chatback_followup_attempt',
    channel: 'sms',
    direction: 'outbound',
    messageText: message,
    metadata: { followUpNumber, phone: lead.phone },
  });

  try {
    await sendColdSms(lead.phone ?? '', message);
    logger.info('cold chatback followup: sent', { leadId: lead.id, followUpNumber });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'sms_chatback_followup_sent',
      channel: 'sms',
      direction: 'outbound',
      status: 'success',
      messageText: message,
      metadata: { followUpNumber, phone: lead.phone },
    });
  } catch (err) {
    logger.error('cold chatback followup: sendColdSms failed', {
      leadId: lead.id, followUpNumber, error: getErrorMessage(err),
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'sms_chatback_followup_failed',
      channel: 'sms',
      direction: 'outbound',
      status: 'failed',
      messageText: message,
      errorMessage: getErrorMessage(err),
      metadata: { followUpNumber, phone: lead.phone },
    });
    throw err;
  }

  const isLast = followUpNumber === 3;
  const { error } = await supabase.rpc('cold_sms_increment_chatback_followup', {
    p_lead_id:      lead.id,
    p_follow_count: followUpNumber,
    p_is_last:      isLast,
  });
  if (error) {
    logger.error('cold chatback followup: increment failed', { leadId: lead.id, error });
  }

  // After 3 follow-ups exhausted with no reply → enroll in Instantly email campaign
  if (isLast) {
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'instantly_enroll_triggered',
      channel: 'email',
      direction: 'outbound',
      metadata: { trigger: 'chatback_followup_3_exhausted' },
    });
    await enrollColdLeadInInstantly(lead);
    logger.info('cold chatback followup: enrolled in Instantly after 3 unanswered follow-ups', {
      leadId: lead.id,
    });
  }

  // Append to conversation
  try {
    const { data: convData } = await supabase
      .from('leads')
      .select('conversation')
      .eq('id', lead.id)
      .single();
    const convId = (convData as { conversation: string | null } | null)?.conversation;
    if (convId) {
      await supabase.rpc('cold_sms_append_conversation', {
        p_conversation_id: convId,
        p_is_first:        false,
        p_direction:       'Sent',
        p_text:            message,
      });
      await supabase.rpc('cold_sms_upsert_analytics', {
        p_date:          new Date().toISOString().split('T')[0],
        p_messages_sent: 1,
        p_replies:       0,
        p_interested:    0,
      });
    }
  } catch (err) {
    logger.error('cold chatback followup: conversation append failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
  }
}

export async function runColdSmschatbackFollowup(): Promise<void> {
  // Respect SMS window - follow-up messages are outbound, not reactive
  if (!isWithinSmsWindow()) {
    logger.debug('cold-sms-chatback-followup: outside SMS window, skipping', {
      businessTime: localTimeLabel(),
    });
    return;
  }

  logger.info('cold-sms-chatback-followup: tick started');

  const cutoffAt = new Date(Date.now() - MAX_AGE_MS).toISOString();

  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, cold_sms_chatback_last_outbound_at, cold_sms_chatback_followup_count, appointment_booked_for')
    .eq('cold_sms_chatback_followup_active', true)
    .lt('cold_sms_chatback_followup_count', 3)
    .gte('cold_sms_chatback_last_outbound_at', cutoffAt)
    .limit(30);

  if (error) {
    logger.error('cold-sms-chatback-followup: query failed', { error });
    return;
  }

  const leads = (data as ColdFollowupLead[]) ?? [];
  logger.info('cold-sms-chatback-followup: leads to process', { count: leads.length });

  for (const lead of leads) {
    try {
      await processOneColdFollowupLead(lead);
    } catch (err) {
      logger.error('cold-sms-chatback-followup: processOneLead failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  }

  logger.info('cold-sms-chatback-followup: tick complete');
}
