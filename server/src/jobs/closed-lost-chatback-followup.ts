import { supabase } from '../db/client';
import { sendClosedLostSms } from '../services/closed-lost-sms';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';
import { REP_NAME } from '../config/business';

// ── Timing thresholds ─────────────────────────────────────────────────────────

const FOLLOWUP_1_MS = 24 * 60 * 60 * 1000;
const FOLLOWUP_2_MS = 48 * 60 * 60 * 1000;
const FOLLOWUP_3_MS = 72 * 60 * 60 * 1000;
const MAX_AGE_MS    = 80 * 60 * 60 * 1000;

// ── Follow-up messages ────────────────────────────────────────────────────────

const FOLLOW_UP_MESSAGES: Record<1 | 2 | 3, (firstName: string) => string> = {
  1: (fn) =>
    `Hey ${fn}, just checking in to see if my last message reached you okay. No rush, just wanted to make sure it didn't get buried.\n\n${REP_NAME}`,
  2: (fn) =>
    `Still here whenever you're ready, ${fn}. No pressure at all. Happy to chat when the timing works.\n\n${REP_NAME}`,
  3: (_fn) =>
    `Last one from me for now. If this isn't the right time, no worries at all. I'll be here whenever you want to pick things back up.\n\n${REP_NAME}`,
};

// ── Types ─────────────────────────────────────────────────────────────────────

interface ClosedLostChatbackLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  cl_chatback_last_outbound_at: string | null;
  cl_chatback_followup_count: number;
  appointment_booked_for: string | null;
}

function getFirstName(contactName: string | null): string {
  return (contactName ?? '').trim().split(/\s+/)[0] ?? 'there';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Process one lead ──────────────────────────────────────────────────────────

async function processOneClosedLostChatbackLead(lead: ClosedLostChatbackLead): Promise<void> {
  if (!lead.cl_chatback_last_outbound_at) return;

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('closedLostChatback: lead has future booking, skipping', { leadId: lead.id });
    return;
  }

  const elapsed     = Date.now() - new Date(lead.cl_chatback_last_outbound_at).getTime();
  const followCount = lead.cl_chatback_followup_count ?? 0;

  let followUpNumber: 1 | 2 | 3 | null = null;
  if      (followCount === 0 && elapsed >= FOLLOWUP_1_MS) followUpNumber = 1;
  else if (followCount === 1 && elapsed >= FOLLOWUP_2_MS) followUpNumber = 2;
  else if (followCount === 2 && elapsed >= FOLLOWUP_3_MS) followUpNumber = 3;

  if (!followUpNumber) return;

  const firstName = getFirstName(lead.contact_name);
  const message   = FOLLOW_UP_MESSAGES[followUpNumber](firstName);

  try {
    await sendClosedLostSms(
      { id: lead.id, phone: lead.phone, email: lead.email, contact_name: lead.contact_name, company_name: lead.company_name },
      message,
      `cl_chatback_followup_${followUpNumber}`,
    );
    logger.info('closedLostChatback: sent followup', { leadId: lead.id, followUpNumber });
  } catch (err) {
    logger.error('closedLostChatback: sendClosedLostSms failed', {
      leadId: lead.id, followUpNumber, error: getErrorMessage(err),
    });
    throw err;
  }

  const isLast = followUpNumber === 3;

  // Update chatback tracking fields.
  // NOTE: cl_chatback_last_outbound_at is intentionally NOT updated here - it records
  // when the INITIAL chatback was activated (inbound message received), and all
  // followup thresholds (24h/48h/72h) are measured from that original timestamp.
  const { error: updateErr } = await supabase
    .from('leads')
    .update({
      cl_chatback_followup_count:  followUpNumber,
      cl_chatback_followup_active: !isLast,
    })
    .eq('id', lead.id);

  if (updateErr) {
    logger.error('closedLostChatback: update failed', { leadId: lead.id, error: updateErr });
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function processClosedLostChatbackBatch(): Promise<void> {
  if (!isWithinSmsWindow()) {
    logger.debug('closedLostChatback: outside SMS window, skipping', {
      businessTime: localTimeLabel(),
    });
    return;
  }

  logger.info('closedLostChatback: tick started');

  const cutoffAt = new Date(Date.now() - MAX_AGE_MS).toISOString();

  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, cl_chatback_last_outbound_at, cl_chatback_followup_count, appointment_booked_for')
    .eq('cl_chatback_followup_active', true)
    .lt('cl_chatback_followup_count', 3)
    .gte('cl_chatback_last_outbound_at', cutoffAt)
    .limit(30);

  if (error) {
    logger.error('closedLostChatback: query failed', { error });
    return;
  }

  const leads = (data as ClosedLostChatbackLead[]) ?? [];
  logger.info('closedLostChatback: leads to process', { count: leads.length });

  for (const lead of leads) {
    try {
      await processOneClosedLostChatbackLead(lead);
    } catch (err) {
      logger.error('closedLostChatback: processOne failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  }

  logger.info('closedLostChatback: tick complete');
}
