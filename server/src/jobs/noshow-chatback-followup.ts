import { supabase } from '../db/client';
import {
  sendNoshowChatbackFollowUp,
  type NoshowChatbackLead,
} from '../services/noshow-chatback-tracker';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const FOLLOWUP_1_MS = 24 * 60 * 60 * 1000;
const FOLLOWUP_2_MS = 48 * 60 * 60 * 1000;
const FOLLOWUP_3_MS = 72 * 60 * 60 * 1000;
const MAX_AGE_MS    = 80 * 60 * 60 * 1000;

async function processOneNoshowChatbackLead(lead: NoshowChatbackLead): Promise<void> {
  if (!lead.ns_chatback_last_outbound_at) return;

  const elapsed    = Date.now() - new Date(lead.ns_chatback_last_outbound_at).getTime();
  const followCount = lead.ns_chatback_followup_count ?? 0;

  if      (followCount === 0 && elapsed >= FOLLOWUP_1_MS) await sendNoshowChatbackFollowUp(lead, 1);
  else if (followCount === 1 && elapsed >= FOLLOWUP_2_MS) await sendNoshowChatbackFollowUp(lead, 2);
  else if (followCount === 2 && elapsed >= FOLLOWUP_3_MS) await sendNoshowChatbackFollowUp(lead, 3);
}

export async function processNoshowChatbackBatch(): Promise<void> {
  if (!isWithinSmsWindow()) {
    logger.debug('noshow-chatback: outside SMS window, skipping', { businessTime: localTimeLabel() });
    return;
  }

  logger.info('noshow-chatback: tick started');

  const cutoffAt = new Date(Date.now() - MAX_AGE_MS).toISOString();

  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, phone, ns_chatback_last_outbound_at, ns_chatback_followup_count')
    .eq('ns_chatback_followup_active', true)
    .lt('ns_chatback_followup_count', 3)
    .gte('ns_chatback_last_outbound_at', cutoffAt)
    .limit(30);

  if (error) {
    logger.error('noshow-chatback: query failed', { error });
    return;
  }

  const leads = (data as NoshowChatbackLead[]) ?? [];
  logger.info('noshow-chatback: leads to process', { count: leads.length });

  for (const lead of leads) {
    try {
      await processOneNoshowChatbackLead(lead);
    } catch (err) {
      logger.error('noshow-chatback: processOne failed', { leadId: lead.id, error: getErrorMessage(err) });
    }
  }

  logger.info('noshow-chatback: tick complete');
}
