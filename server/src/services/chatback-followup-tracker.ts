import axios from 'axios';
import { supabase } from '../db/client';
import type { Lead } from '../db/leads';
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

/** Extract the rep's first name from the HubSpot contact summary (format: "Owner: First Last | ..."). Falls back to REP_NAME. */
function extractRepFirstName(summary: string | null | undefined): string {
  if (!summary) return REP_NAME;
  const match = summary.match(/Owner:\s*([A-Za-z]+)/);
  return match?.[1] ?? REP_NAME;
}

// ─── Follow-up message templates ─────────────────────────────────────────────

const FOLLOW_UP_MESSAGES: Record<1 | 2 | 3, (firstName: string) => string> = {
  1: (fn) =>
    `Hey ${fn}, just checking in — did my last message reach you okay? No rush at all, just want to make sure it didn't get buried!`,
  2: (fn) =>
    `Still here whenever you're ready, ${fn} — no pressure at all. Happy to chat when the timing's right.`,
  3: (_fn) =>
    `Last one from me for now — if this isn't the right time, no worries at all. I'll be here whenever you want to pick things back up!`,
};

// ─── DB Helpers ───────────────────────────────────────────────────────────────

/**
 * Activate chatback follow-up cadence after we send any outbound chatback reply.
 * Resets the counter each time we send a new reply (so each new exchange gets fresh 3 follow-ups).
 */
export async function setChatbackFollowupActive(
  leadId: string,
  channel: 'email' | 'sms',
  replyUuid?: string | null,
  eaccount?: string | null,
): Promise<void> {
  const update: Record<string, unknown> = {
    chatback_followup_active:  true,
    chatback_last_outbound_at: new Date().toISOString(),
    chatback_followup_count:   0,
    chatback_followup_channel: channel,
  };
  if (replyUuid !== undefined) update['chatback_reply_uuid']     = replyUuid;
  if (eaccount  !== undefined) update['chatback_reply_eaccount'] = eaccount;

  const { error } = await supabase.from('leads').update(update).eq('id', leadId);
  if (error) logger.error('setChatbackFollowupActive failed', { leadId, error });
}

/**
 * Deactivate follow-up cadence - called when lead replies to any message.
 * Does NOT mark lead as dead; normal chatback processing continues.
 */
export async function deactivateChatbackFollowup(leadId: string): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({ chatback_followup_active: false, chatback_followup_count: 0 })
    .eq('id', leadId);
  if (error) logger.error('deactivateChatbackFollowup failed', { leadId, error });
}

// ─── Follow-up senders ────────────────────────────────────────────────────────

async function sendEmailFollowUp(
  lead: Lead,
  followUpNumber: 1 | 2 | 3,
): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  const replyUuid    = lead.chatback_reply_uuid;
  const eaccount     = lead.chatback_reply_eaccount;
  const firstName    = getFirstName(lead.contact_name);
  const message      = FOLLOW_UP_MESSAGES[followUpNumber](firstName);

  if (!apiKey || !replyUuid) {
    logger.warn('sendEmailFollowUp: missing apiKey or replyUuid', {
      leadId: lead.id,
      followUpNumber,
    });
    return;
  }

  await axios.post(
    'https://api.instantly.ai/api/v2/emails/reply',
    {
      eaccount: eaccount ?? undefined,
      reply_to_uuid: replyUuid,
      subject: 'Re: our conversation',
      body: { html: message, text: message },
    },
    { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
  );
  logger.info('sendEmailFollowUp: sent', { leadId: lead.id, followUpNumber });
}

async function sendSmsFollowUp(
  lead: Lead,
  followUpNumber: 1 | 2 | 3,
): Promise<void> {
  const firstName = getFirstName(lead.contact_name);
  const repName   = extractRepFirstName(lead.hubspotContactSummary);
  const message   = `${FOLLOW_UP_MESSAGES[followUpNumber](firstName)}\n${repName}`;
  await sendSms(lead, message);
  logger.info('sendSmsFollowUp: sent', { leadId: lead.id, followUpNumber });
}

// ─── Main dispatch ────────────────────────────────────────────────────────────

/**
 * Send chatback follow-up #1, #2, or #3 and update the DB counter.
 * After #3, deactivates follow-ups but keeps the lead fully active.
 */
export async function sendChatbackFollowUp(
  lead: Lead,
  followUpNumber: 1 | 2 | 3,
): Promise<void> {
  const channel = (lead.chatback_followup_channel as 'email' | 'sms' | null) ?? 'sms';

  try {
    if (channel === 'email') {
      await sendEmailFollowUp(lead, followUpNumber);
    } else {
      await sendSmsFollowUp(lead, followUpNumber);
    }
  } catch (err: unknown) {
    logger.error('sendChatbackFollowUp: send failed', {
      leadId: lead.id,
      channel,
      followUpNumber,
      error: getErrorMessage(err),
    });
    throw err;
  }

  const isLast = followUpNumber === 3;

  const { error } = await supabase
    .from('leads')
    .update({
      chatback_followup_count:   followUpNumber,
      chatback_last_followup_at: new Date().toISOString(),
      // After #3: deactivate cadence but keep lead fully active for future replies
      ...(isLast ? { chatback_followup_active: false } : {}),
    })
    .eq('id', lead.id);

  if (error) {
    logger.error('sendChatbackFollowUp: DB update failed', { leadId: lead.id, error });
  }
}
