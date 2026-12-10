import { supabase } from '../db/client';
import type { Lead } from '../db/leads';
import { sendChatbackFollowUp } from '../services/chatback-followup-tracker';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── Follow-up timing (from chatback_last_outbound_at) ───────────────────────
// Each threshold is from the ORIGINAL outbound, not the last follow-up.
// This gives a steady 24h → 48h → 72h spread that doesn't pile up.

const FOLLOWUP_1_MS  = 24 * 60 * 60 * 1000;  // 24 hours
const FOLLOWUP_2_MS  = 48 * 60 * 60 * 1000;  // 48 hours
const FOLLOWUP_3_MS  = 72 * 60 * 60 * 1000;  // 72 hours
const MAX_AGE_MS     = 80 * 60 * 60 * 1000;  // 80 hours - stop fetching ancient rows

// ─── Per-lead processor ───────────────────────────────────────────────────────

async function processOneChatbackLead(lead: Lead): Promise<void> {
  if (!lead.chatback_last_outbound_at) return;

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('chatback-followup: lead has future booking, skipping', { leadId: lead.id });
    return;
  }

  const elapsed     = Date.now() - new Date(lead.chatback_last_outbound_at).getTime();
  const followCount = lead.chatback_followup_count ?? 0;

  if      (followCount === 0 && elapsed >= FOLLOWUP_1_MS) await sendChatbackFollowUp(lead, 1);
  else if (followCount === 1 && elapsed >= FOLLOWUP_2_MS) await sendChatbackFollowUp(lead, 2);
  else if (followCount === 2 && elapsed >= FOLLOWUP_3_MS) await sendChatbackFollowUp(lead, 3);
  // else: not yet due - check again next tick
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function runChatbackFollowup(): Promise<void> {
  // Respect SMS window - follow-up messages are outbound, not reactive
  if (!isWithinSmsWindow()) {
    logger.debug('runChatbackFollowup: outside SMS window, skipping', {
      businessTime: localTimeLabel(),
    });
    return;
  }

  logger.info('runChatbackFollowup: tick started');

  const cutoffAt = new Date(Date.now() - MAX_AGE_MS).toISOString();

  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, hubspot_contact_vid, ' +
      'chatback_followup_active, chatback_last_outbound_at, chatback_followup_count, ' +
      'chatback_last_followup_at, chatback_followup_channel, ' +
      'chatback_reply_uuid, chatback_reply_eaccount, appointment_booked_for',
    )
    .eq('chatback_followup_active', true)
    .lt('chatback_followup_count', 3)
    .gte('chatback_last_outbound_at', cutoffAt)
    .limit(30);

  if (error) {
    logger.error('runChatbackFollowup: query failed', { error });
    return;
  }

  const leads = (data as unknown as Lead[]) ?? [];
  logger.info('runChatbackFollowup: leads to process', { count: leads.length });

  for (const lead of leads) {
    try {
      await processOneChatbackLead(lead);
    } catch (err: unknown) {
      logger.error('runChatbackFollowup: processOneChatbackLead failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  logger.info('runChatbackFollowup: tick complete');
}
