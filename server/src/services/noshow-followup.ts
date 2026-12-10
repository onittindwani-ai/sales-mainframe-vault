import { supabase } from '../db/client';
import { sendSms } from './sms';
import { updateContactProperties, logSmsActivity } from './hubspot';
import { generateNoshowSequences } from './noshow-sequence-generator';
import { enrollNoshowInInstantly } from './noshow-emails';
import { updateNoshowFollowupSequences } from '../db/noshow-sequences';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

interface DueNoshowSmsRow {
  row_id: string;
  l_id: string;
  c_id: string;
  s_no: number;
  d_no: number;
  a_type: string;
  t_tz: string;
}

interface NoshowSmsLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  followup_attempt_count_sms: number | null;
  appointment_booked_for: string | null;
  outreach_status: string | null;
  appointment_noshow_followup_sequence_active: boolean | null;
  location: string | null;
  outreach_plan: null;
  next_outreach_json: null;
  next_outreach_at: null;
  mql_current_step: null;
  hubspotContactSummary: null;
  last_sms_sent: null;
  sms_messages_sent: null;
  leadlist_used: null;
  hubspot_contact_url: null;
  exactLocationToUseForSms: null;
  website: null;
  personal_phone_number: null;
  first_call_or_second: null;
  mqlLeadNewOrExisting: null;
  status: null;
  voice_used: null;
  first_call_sent_or_not: null;
  first_call_sent_at: null;
  all_calls_sent_timestamps: null;
  last_called_at: null;
  call_summary: null;
  followup_call_human_pickup_detected: null;
  followup_lock: null;
  appointment_booked_for_hubspot_tz: null;
  hubspot_meeting_link: null;
  instantly_lead_id: null;
  email_replied_to: null;
  replied_to_emails_count: null;
  last_reply_from_lead: null;
  sms_replied_to_or_not: null;
  last_sms_reply_received_text: null;
  last_message_replied_to: null;
  error_details: null;
  booking_link_sent: null;
  booking_link_sent_at: null;
  booking_follow_up_count: null;
  booking_last_follow_up_at: null;
  hubspot_poll_done: null;
  booking_deactivated: null;
  booking_link_channel: null;
  chatback_followup_active: null;
  chatback_last_outbound_at: null;
  chatback_followup_count: null;
  chatback_last_followup_at: null;
  chatback_followup_channel: null;
  chatback_reply_uuid: null;
  chatback_reply_eaccount: null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Map the step number from the 6-step no-show plan to a 1-3 SMS attempt index.
 * SMS steps in the new plan: 2, 4, 6 → attempts 1-3.
 */
function stepNumberToAttempt(stepNumber: number): number {
  const map: Record<number, number> = { 2: 1, 4: 2, 6: 3 };
  return map[stepNumber] ?? Math.min(stepNumber, 3);
}

function pickSmsFromSequences(
  seqs: { sms_1: string | null; sms_2: string | null; sms_3: string | null },
  attempt: number,
): string {
  if (attempt === 1) return seqs.sms_1 ?? '';
  if (attempt === 2) return seqs.sms_2 ?? '';
  return seqs.sms_3 ?? '';
}

// ── Core processor ────────────────────────────────────────────────────────────

/**
 * Called every minute by pg_cron via POST /api/scheduler/noshow-followup.
 * Uses the get_due_no_show_followups_sms RPC to atomically claim and send
 * the next pending SMS step for each eligible no-show lead.
 */
export async function processNoshowFollowups(): Promise<void> {
  logger.debug('processNoshowFollowups: tick');

  // Gate: only send SMS within the configured SMS window (business hours, weekdays)
  if (!isWithinSmsWindow()) {
    logger.debug('processNoshowFollowups: outside SMS window, skipping', { localTime: localTimeLabel() });
    return;
  }

  // Claim due SMS steps atomically
  const { data: dueRows, error } = await supabase.rpc('get_due_no_show_followups_sms');

  if (error) {
    logger.error('processNoshowFollowups: RPC failed', { error });
    return;
  }

  if (!dueRows || (dueRows as DueNoshowSmsRow[]).length === 0) {
    logger.debug('processNoshowFollowups: no due SMS steps');
    return;
  }

  const rows = dueRows as DueNoshowSmsRow[];
  logger.info('processNoshowFollowups: processing SMS steps', { count: rows.length });

  for (const row of rows) {
    try {
      await sendNoshowSms(row);
    } catch (err) {
      logger.error('processNoshowFollowups: SMS step failed', {
        leadId: row.l_id,
        stepNumber: row.s_no,
        error: getErrorMessage(err),
      });
    }
  }
}

async function sendNoshowSms(row: DueNoshowSmsRow): Promise<void> {
  // Fetch full lead data
  const { data: leadData, error: leadErr } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, hubspot_contact_vid, followup_attempt_count_sms, appointment_booked_for, outreach_status, sms_replied_to_or_not, email_replied_to',
    )
    .eq('id', row.l_id)
    .single();

  if (leadErr || !leadData) {
    logger.error('sendNoshowSms: lead not found', { leadId: row.l_id });
    return;
  }

  const lead = leadData as { id: string; contact_name: string | null; email: string | null; phone: string | null; company_name: string | null; hubspot_contact_vid: string | null; followup_attempt_count_sms: number | null; appointment_booked_for: string | null; outreach_status: string | null; sms_replied_to_or_not: boolean | null; email_replied_to: boolean | null };

  if (!lead.phone) {
    logger.warn('sendNoshowSms: lead has no phone, skipping', { leadId: lead.id });
    return;
  }

  // If the lead rebooked (appointment is in the future), stop followup
  if (lead.appointment_booked_for) {
    const apptDate = new Date(lead.appointment_booked_for);
    if (apptDate > new Date()) {
      logger.info('sendNoshowSms: appointment is future - rebooked, completing followup', {
        leadId: lead.id, appointment_booked_for: lead.appointment_booked_for,
      });
      const { error: rebookErr } = await supabase.from('no_show_followups').update({ status: 'completed_rebooked' }).eq('id', row.row_id);
      if (rebookErr) logger.warn('noshow-followup: completed_rebooked update failed', { error: rebookErr.message });
      if (lead.hubspot_contact_vid) {
        updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'No-show Rebooked',
        }).catch((err: unknown) => {
          logger.warn('sendNoshowSms: HubSpot rebooked update failed', {
            leadId: lead.id,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      return;
    }
  }

  if (lead.email_replied_to) {
    logger.info('sendNoshowSms: lead replied to email - skipping no-show SMS', { leadId: lead.id });
    return;
  }

  if (lead.sms_replied_to_or_not) {
    logger.info('sendNoshowSms: lead replied to SMS - skipping no-show SMS', { leadId: lead.id });
    return;
  }

  const attempt = stepNumberToAttempt(row.s_no);

  // Lazy sequence generation: ensure AI-generated SMS exists before sending
  const sequences = await generateNoshowSequences(row.row_id, row.l_id);
  if (!sequences || !sequences.sms_1) {
    logger.error('sendNoshowSms: sequence generation failed, cannot send', {
      leadId: lead.id, rowId: row.row_id, stepNumber: row.s_no,
    });
    return;
  }

  const message = pickSmsFromSequences(sequences, attempt);

  // Build Lead-compatible object for sendSms
  const smsLead: NoshowSmsLead = {
    id: lead.id,
    contact_name: lead.contact_name,
    email: lead.email,
    phone: lead.phone,
    company_name: lead.company_name,
    hubspot_contact_vid: lead.hubspot_contact_vid,
    followup_attempt_count_sms: lead.followup_attempt_count_sms,
    appointment_booked_for: lead.appointment_booked_for,
    outreach_status: lead.outreach_status,
    appointment_noshow_followup_sequence_active: null,
    location: null, outreach_plan: null, next_outreach_json: null, next_outreach_at: null,
    mql_current_step: null, hubspotContactSummary: null, last_sms_sent: null,
    sms_messages_sent: null, leadlist_used: null, hubspot_contact_url: null,
    exactLocationToUseForSms: null, website: null, personal_phone_number: null,
    first_call_or_second: null, mqlLeadNewOrExisting: null, status: null, voice_used: null,
    first_call_sent_or_not: null, first_call_sent_at: null, all_calls_sent_timestamps: null,
    last_called_at: null, call_summary: null, followup_call_human_pickup_detected: null,
    followup_lock: null, appointment_booked_for_hubspot_tz: null, hubspot_meeting_link: null,
    instantly_lead_id: null, email_replied_to: null, replied_to_emails_count: null,
    last_reply_from_lead: null, sms_replied_to_or_not: null, last_sms_reply_received_text: null,
    last_message_replied_to: null, error_details: null,
    booking_link_sent: null, booking_link_sent_at: null, booking_follow_up_count: null,
    booking_last_follow_up_at: null, hubspot_poll_done: null, booking_deactivated: null,
    booking_link_channel: null, chatback_followup_active: null, chatback_last_outbound_at: null,
    chatback_followup_count: null, chatback_last_followup_at: null, chatback_followup_channel: null,
    chatback_reply_uuid: null, chatback_reply_eaccount: null,
  };

  // Send SMS (rate-limited via sms.ts sliding window)
  // Cast through unknown - NoshowSmsLead satisfies the fields sendSms actually reads
  await sendSms(smsLead as unknown as Parameters<typeof sendSms>[0], message);

  // On first SMS attempt, enroll in Instantly email campaign (if lead hasn't replied via SMS)
  // Instantly campaign has a 1-day start delay configured, so email_1 sends on Day 2 as intended
  if (attempt === 1 && lead.email && !lead.sms_replied_to_or_not) {
    void (async () => {
      try {
        const enrolled = await enrollNoshowInInstantly(
          { id: lead.id, email: lead.email, contact_name: lead.contact_name, company_name: lead.company_name },
          sequences,
        );
        await updateNoshowFollowupSequences(row.row_id, { instantly_enrolled: enrolled });
        logger.info('sendNoshowSms: Instantly enrolled on first SMS', { leadId: lead.id, enrolled });
        if (enrolled && lead.hubspot_contact_vid) {
          updateContactProperties(lead.hubspot_contact_vid, {
            outbound_contact_status: 'No-show Email Enrolled',
          }).catch((err: unknown) => {
            logger.warn('sendNoshowSms: HubSpot email-enrolled update failed', {
              leadId: lead.id,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      } catch (err) {
        logger.error('sendNoshowSms: Instantly enrollment failed (non-fatal)', {
          leadId: lead.id, error: getErrorMessage(err),
        });
      }
    })();
  }

  // Tag lead_campaign_type on first SMS attempt (idempotent, non-fatal)
  if (attempt === 1) {
    void supabase
      .from('leads')
      .update({ lead_campaign_type: 'Outbound No-Show Campaign' })
      .eq('id', lead.id)
      .then(({ error }) => {
        if (error) logger.error('sendNoshowSms: lead_campaign_type update failed', { leadId: lead.id, error });
        else logger.info('sendNoshowSms: lead_campaign_type set to Outbound No-Show Campaign', { leadId: lead.id });
      });
  }

  // HubSpot sync (non-fatal)
  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: `[No-show SMS follow-up step ${row.s_no} / attempt ${attempt}]: ${message}`,
        direction: 'OUTBOUND',
      });
      const contactProps: Record<string, string> = {
        outbound_contact_status: `No-show SMS Follow-up ${attempt}`,
      };
      if (attempt === 1) {
        contactProps['outbound_campaign'] = 'Outbound No-Show Campaign';
      }
      await updateContactProperties(lead.hubspot_contact_vid, contactProps);
    } catch (hsErr) {
      logger.error('sendNoshowSms: HubSpot update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }

  // SMS analytics (non-fatal)
  try {
    await supabase.rpc('increment_sms_analytics', {
      p_date: new Date().toISOString().split('T')[0],
      p_messages_sent: 1,
    });
  } catch {
    // non-fatal
  }

  // Conversations table: append outbound SMS to all_messages_content (non-fatal)
  if (row.c_id) {
    try {
      const { data: convRow } = await supabase
        .from('conversations')
        .select('all_messages_content')
        .eq('id', row.c_id)
        .single();
      const existing = (convRow as { all_messages_content: string | null } | null)?.all_messages_content ?? '';
      const timestamp = new Date().toISOString();
      const appendedEntry = `[${timestamp}] [Outbound SMS - No-show Step ${row.s_no} / Attempt ${attempt}]: ${message}`;
      const updated = existing ? `${existing}\n\n${appendedEntry}` : appendedEntry;
      const { error: convErr } = await supabase
        .from('conversations')
        .update({ all_messages_content: updated })
        .eq('id', row.c_id);
      if (convErr) {
        logger.error('sendNoshowSms: conversations update failed', { leadId: lead.id, convId: row.c_id, error: convErr });
      } else {
        logger.info('sendNoshowSms: conversations all_messages_content updated', { leadId: lead.id, convId: row.c_id, stepNumber: row.s_no });
      }
    } catch (convUpdateErr) {
      logger.warn('sendNoshowSms: conversations update threw', { leadId: lead.id, error: getErrorMessage(convUpdateErr) });
    }
  }

  logger.info('sendNoshowSms: sent', {
    leadId: lead.id,
    stepNumber: row.s_no,
    attempt,
  });
}
