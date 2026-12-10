import { supabase } from '../db/client';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { getColdSmsSequences } from '../db/cold-sms-sequences';
import type { ColdSmsSequence } from '../db/cold-sms-sequences';
import { sendColdSms } from '../services/cold-sms';
import { enrollColdLeadInInstantly } from '../services/cold-sms-instantly';
import { updateContactProperties } from '../services/hubspot';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { coldLog } from '../utils/cold-leads-logger';
import { HUBSPOT_CAMPAIGN_VALUES } from '../config/business';

const COLD_SMS_LEAD_LIMIT = 10;

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── Lead shape returned by cold_sms_get_eligible_leads RPC ──────────────────

interface ColdEligibleLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  location: string | null;
  cold_sms_status: string | null;
  cold_sms_current_step: number;
  cold_sms_next_at: string | null;
  cold_sms_lock: boolean;
  cold_sms_messages_sent: number;
  cold_sms_replied: boolean;
  conversation: string | null;
  mqlLeadNewOrExisting: string | null;
  hubspot_contact_vid: string | null;
}

// ─── Template variable resolver ───────────────────────────────────────────────

function resolveTemplate(template: string, lead: ColdEligibleLead): string {
  const firstName = (lead.contact_name ?? '').split(/\s+/)[0] ?? lead.contact_name ?? 'there';
  return template
    .replace(/\{\{contact_name\}\}/g, lead.contact_name ?? 'there')
    .replace(/\{\{first_name\}\}/g, firstName)
    .replace(/\{\{company_name\}\}/g, lead.company_name ?? 'your business')
    .replace(/\{\{location\}\}/g, lead.location ?? '');
}

// ─── Step key from current step number ───────────────────────────────────────
// cold_sms_current_step: 0 = not started, 1 = sms_1 sent, 2 = sms_2 sent, 3 = done
// We send the sequence matching (current_step + 1) → sms_1, sms_2, sms_3

function stepKeyFromCurrentStep(currentStep: number): string | null {
  if (currentStep === 0) return 'sms_1';
  if (currentStep === 1) return 'sms_2';
  if (currentStep === 2) return 'sms_3';
  return null; // 3+ = all done
}

// ─── Per-lead processor ───────────────────────────────────────────────────────

async function processColdLead(
  lead: ColdEligibleLead,
  sequencesMap: Map<string, ColdSmsSequence>,
): Promise<void> {
  // 1. Acquire lock atomically
  const { data: lockAcquired, error: lockError } = await supabase.rpc(
    'cold_sms_lock_lead',
    { p_lead_id: lead.id },
  );
  if (lockError || !lockAcquired) {
    logger.debug('processColdLead: could not acquire lock (already locked), skipping', {
      leadId: lead.id,
    });
    return;
  }

  // Guard: skip if lead has booked an appointment or replied to an email on any channel
  const { data: guardFlags } = await supabase
    .from('leads')
    .select('appointment_booked_for, email_replied_to')
    .eq('id', lead.id)
    .single();
  const gf = guardFlags as { appointment_booked_for: string | null; email_replied_to: boolean | null } | null;
  if (gf?.appointment_booked_for && new Date(gf.appointment_booked_for) > new Date()) {
    logger.info('processColdLead: lead has future appointment - skipping cold SMS', { leadId: lead.id });
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }
  if (gf?.email_replied_to) {
    logger.info('processColdLead: lead replied to email - skipping cold SMS', { leadId: lead.id });
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }

  const stepKey = stepKeyFromCurrentStep(lead.cold_sms_current_step);

  if (!stepKey) {
    // Already completed all 3 steps - mark done and unlock
    await supabase.rpc('cold_sms_complete_lead', { p_lead_id: lead.id });
    logger.info('processColdLead: all steps done, completed', { leadId: lead.id });
    return;
  }

  const sequence = sequencesMap.get(stepKey);
  if (!sequence || !sequence.is_active) {
    logger.warn('processColdLead: sequence not found or inactive', {
      leadId: lead.id,
      stepKey,
    });
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }

  // 2. Skip if lead already replied (in active chatback conversation)
  if (lead.cold_sms_replied) {
    logger.info('processColdLead: lead already replied - skipping outbound', {
      leadId: lead.id,
      stepKey,
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'sms_outbound_skipped',
      channel: 'sms',
      direction: 'outbound',
      status: 'skipped',
      stepKey,
      errorMessage: 'Lead already replied - skipping outbound',
    });
    await supabase.rpc('cold_sms_log_attempt', {
      p_lead_id: lead.id,
      p_step: sequence.step_number,
      p_key: stepKey,
      p_status: 'skipped',
      p_sub_idx: null,
      p_text: null,
      p_telnyx_id: null,
      p_error: 'Lead already replied - skipping outbound',
    });
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }

  // Per-day SMS limit: 1 SMS per lead per day
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const { count: smsToday, error: smsCountErr } = await supabase
    .from('cold_sms_outreach_logs')
    .select('id', { count: 'exact', head: true })
    .eq('lead_id', lead.id)
    .eq('status', 'sent')
    .gte('created_at', todayStart.toISOString());

  if (smsCountErr) {
    logger.warn('processColdLead: daily SMS count failed - skipping as safety measure', {
      leadId: lead.id, error: getErrorMessage(smsCountErr),
    });
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }

  if ((smsToday ?? 0) >= 1) {
    logger.info('processColdLead: daily SMS limit reached, deferring to tomorrow', { leadId: lead.id, stepKey });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'sms_outbound_skipped',
      channel: 'sms',
      direction: 'outbound',
      status: 'skipped',
      stepKey,
      errorMessage: 'Daily SMS limit reached (1/day) - deferred to tomorrow',
    });
    await supabase.rpc('cold_sms_log_attempt', {
      p_lead_id: lead.id,
      p_step:    sequence.step_number,
      p_key:     stepKey,
      p_status:  'skipped_daily_limit',
      p_sub_idx: null,
      p_text:    null,
      p_telnyx_id: null,
      p_error:   'Daily SMS limit reached - deferred to tomorrow',
    });
    const tomorrowAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await supabase.from('leads').update({
      cold_sms_next_at: tomorrowAt.toISOString(),
    }).eq('id', lead.id);
    await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    return;
  }

  // HubSpot: set outbound_campaign on first SMS send (sms_1)
  if (stepKey === 'sms_1' && lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, {
      outbound_campaign: HUBSPOT_CAMPAIGN_VALUES.cold,
    }).catch((err: unknown) => {
      logger.warn('processColdLead: HubSpot outbound_campaign update failed', {
        leadId: lead.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  let convId: string | null = null;
  let lastTelnyxId = '';
  const sentTexts: string[] = [];
  let anyFailed = false;

  try {
    // 3. Get or create conversation
    const { data: convIdData, error: convErr } = await supabase.rpc(
      'cold_sms_get_or_create_conversation',
      { p_lead_id: lead.id },
    );
    if (convErr) throw new Error(`get_or_create_conversation failed: ${convErr.message}`);
    convId = convIdData as string;

    const isFirstConversationEntry = !lead.conversation;

    // 4. Resolve and send each sub-message in order
    const subMessages = sequence.sub_messages;
    const subKeys = Object.keys(subMessages).sort(); // message_1, message_2, message_3

    let subIndex = 0;
    for (const subKey of subKeys) {
      const rawText = subMessages[subKey];
      if (!rawText) continue;

      const resolvedText = resolveTemplate(rawText, lead);
      subIndex++;

      coldLog({
        leadId: lead.id,
        leadEmail: lead.email,
        eventType: 'sms_outbound_attempt',
        channel: 'sms',
        direction: 'outbound',
        stepKey,
        messageText: resolvedText,
        metadata: { subKey, subIndex, phone: lead.phone },
      });

      try {
        const result = await sendColdSms(lead.phone ?? '', resolvedText);
        lastTelnyxId = result.telnyxMessageId;
        sentTexts.push(resolvedText);

        coldLog({
          leadId: lead.id,
          leadEmail: lead.email,
          eventType: 'sms_outbound_sent',
          channel: 'sms',
          direction: 'outbound',
          status: 'success',
          stepKey,
          messageText: resolvedText,
          metadata: { subKey, subIndex, telnyxMessageId: lastTelnyxId, phone: lead.phone },
        });

        // 5. Append to conversation (is_first only on the very first message ever)
        const isFirst = isFirstConversationEntry && sentTexts.length === 1;
        await supabase.rpc('cold_sms_append_conversation', {
          p_conversation_id: convId,
          p_is_first: isFirst,
          p_direction: 'Sent',
          p_text: resolvedText,
        });

        // 6. Increment analytics per sub-message
        const today = new Date().toISOString().split('T')[0];
        await supabase.rpc('cold_sms_upsert_analytics', {
          p_date: today,
          p_messages_sent: 1,
          p_replies: 0,
          p_interested: 0,
        });
      } catch (subErr: unknown) {
        logger.error('processColdLead: sub-message send failed', {
          leadId: lead.id,
          stepKey,
          subIndex,
          error: getErrorMessage(subErr),
        });
        anyFailed = true;

        coldLog({
          leadId: lead.id,
          leadEmail: lead.email,
          eventType: 'sms_outbound_failed',
          channel: 'sms',
          direction: 'outbound',
          status: 'failed',
          stepKey,
          messageText: resolvedText,
          errorMessage: getErrorMessage(subErr),
          metadata: { subKey, subIndex, phone: lead.phone },
        });

        await supabase.rpc('cold_sms_log_attempt', {
          p_lead_id: lead.id,
          p_step: sequence.step_number,
          p_key: stepKey,
          p_status: 'failed',
          p_sub_idx: subIndex,
          p_text: resolvedText,
          p_telnyx_id: null,
          p_error: getErrorMessage(subErr),
        });

        await notifyError({
          type: 'ColdSmsSubMessageFailed',
          leadId: lead.id,
          error: subErr,
        });
        break; // stop on first sub-message failure
      }
    }

    if (anyFailed || sentTexts.length === 0) {
      // Unlock so scheduler retries on next tick
      await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
      return;
    }

    // 7. Insert messages row (one per outreach step)
    const fullText = sentTexts.join('\n\n');
    const lastText = sentTexts[sentTexts.length - 1] ?? '';
    await supabase.rpc('cold_sms_insert_message', {
      p_lead_id: lead.id,
      p_conversation_id: convId,
      p_last_text: lastText,
      p_full_text: fullText,
      p_telnyx_id: lastTelnyxId,
    });

    // 8. Log successful attempt
    await supabase.rpc('cold_sms_log_attempt', {
      p_lead_id: lead.id,
      p_step: sequence.step_number,
      p_key: stepKey,
      p_status: 'sent',
      p_sub_idx: null,
      p_text: fullText,
      p_telnyx_id: lastTelnyxId,
      p_error: null,
    });

    // 9. Advance or complete
    const nextStepNumber = lead.cold_sms_current_step + 1;

    if (nextStepNumber >= 3) {
      // sms_3 was the last step
      await supabase.rpc('cold_sms_complete_lead', { p_lead_id: lead.id });
      logger.info('processColdLead: completed all 3 steps', { leadId: lead.id, stepKey });

      coldLog({
        leadId: lead.id,
        leadEmail: lead.email,
        eventType: 'sms_sequence_complete',
        channel: 'sms',
        direction: 'outbound',
        status: 'success',
        stepKey,
        metadata: { cold_sms_replied: lead.cold_sms_replied },
      });

      // If lead never replied - enroll in Instantly email campaign
      if (!lead.cold_sms_replied) {
        coldLog({
          leadId: lead.id,
          leadEmail: lead.email,
          eventType: 'instantly_enroll_triggered',
          channel: 'email',
          direction: 'outbound',
          metadata: { trigger: 'sms_sequence_complete_no_reply' },
        });
        await enrollColdLeadInInstantly(lead);
      }
    } else {
      // Compute next_at from the next sequence's offset
      const nextStepKey = stepKeyFromCurrentStep(nextStepNumber);
      const nextSeq = nextStepKey ? sequencesMap.get(nextStepKey) : null;
      const offsetHours = nextSeq?.offset_hours_after_prev ?? 72;
      const nextAt = new Date(Date.now() + offsetHours * 3600_000).toISOString();

      await supabase.rpc('cold_sms_advance_plan', {
        p_lead_id: lead.id,
        p_next_step: nextStepNumber,
        p_next_at: nextAt,
      });

      logger.info('processColdLead: advanced to next step', {
        leadId: lead.id,
        stepKey,
        nextStep: nextStepNumber,
        nextAt,
      });

      coldLog({
        leadId: lead.id,
        leadEmail: lead.email,
        eventType: 'sms_step_advanced',
        channel: 'sms',
        direction: 'outbound',
        status: 'success',
        stepKey,
        metadata: { nextStep: nextStepNumber, nextAt },
      });
    }
  } catch (err: unknown) {
    const errMsg = getErrorMessage(err);
    logger.error('processColdLead: unexpected error', { leadId: lead.id, error: errMsg });
    await notifyError({ type: 'ColdSmsSchedulerLeadError', leadId: lead.id, error: err });

    // Log failed attempt if we know the step
    try {
      await supabase.rpc('cold_sms_log_attempt', {
        p_lead_id: lead.id,
        p_step: sequence?.step_number ?? 0,
        p_key: stepKey,
        p_status: 'failed',
        p_sub_idx: null,
        p_text: null,
        p_telnyx_id: null,
        p_error: errMsg,
      });
    } catch {
      // best-effort
    }

    // Always unlock so we retry next tick
    try {
      await supabase.rpc('cold_sms_unlock_lead', { p_lead_id: lead.id });
    } catch (unlockErr) {
      logger.error('processColdLead: failed to unlock on error', {
        leadId: lead.id,
        error: getErrorMessage(unlockErr),
      });
    }
  }
}

// ─── Main exported scheduler ──────────────────────────────────────────────────

export async function processColdSmsOutreach(): Promise<void> {
  // Respect outreach window: 10am-6pm business time, Mon-Fri only
  if (!isWithinSmsWindow()) {
    logger.debug('cold-sms-scheduler: outside SMS window, skipping tick', {
      businessTime: localTimeLabel(),
    });
    return;
  }

  logger.debug('cold-sms-scheduler: tick');

  // Load all sequences once per tick (shared across all leads in this batch)
  let sequences: ColdSmsSequence[] = [];
  try {
    sequences = await getColdSmsSequences();
  } catch (err) {
    logger.error('cold-sms-scheduler: failed to load sequences', {
      error: getErrorMessage(err),
    });
    await notifyError({ type: 'ColdSmsSchedulerSequenceLoadFailed', error: err });
    return;
  }

  const sequencesMap = new Map<string, ColdSmsSequence>(
    sequences.map((s) => [s.sequence_key, s]),
  );

  // Fetch eligible leads
  let leads: ColdEligibleLead[] = [];
  try {
    const { data, error } = await supabase.rpc('cold_sms_get_eligible_leads', {
      p_limit: COLD_SMS_LEAD_LIMIT,
    });
    if (error) throw new Error(error.message);
    leads = (data as ColdEligibleLead[]) ?? [];
  } catch (err) {
    logger.error('cold-sms-scheduler: failed to get eligible leads', {
      error: getErrorMessage(err),
    });
    await notifyError({ type: 'ColdSmsSchedulerGetLeadsFailed', error: err });
    return;
  }

  if (leads.length === 0) {
    logger.debug('cold-sms-scheduler: no leads to process');
    return;
  }

  logger.info('cold-sms-scheduler: processing leads', { count: leads.length });

  // Process each lead - allSettled so one failure doesn't block others
  await Promise.allSettled(leads.map((lead) => processColdLead(lead, sequencesMap)));
}
