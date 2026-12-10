import { supabase } from '../db/client';
import { insertClosedLostLog, countDialsToday, countSmsToday } from '../db/closed-lost-logs';
import { generateClosedLostSequences, ClosedLostLeadRow } from '../services/closed-lost-sequence-generator';
import { sendClosedLostCall } from '../services/closed-lost-calls';
import { sendClosedLostSms } from '../services/closed-lost-sms';
import { enrollClosedLostInInstantly } from '../services/closed-lost-emails';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { isWithinCallWindow, isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ScheduleStep {
  step: number;
  action: string;
  scheduled_at_local: string;
}

interface OutreachPlan {
  full_schedule: ScheduleStep[];
}

interface ClosedLostEligibleLead {
  lead_id: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  hubspot_contact_summary: string | null;
  next_outreach_json: unknown;
  outreach_plan: unknown;
  cl_deal_lost_reason: string | null;
  cl_deal_name: string | null;
  cl_last_name: string | null;
  cl_close_date: string | null;
  cl_rep_name: string | null;
  cl_latest_traffic_source: string | null;
  lead_campaign_type: string | null;
}

// ── JSON defensive parse ──────────────────────────────────────────────────────

function stripCodeFences(raw: string): string {
  return raw.replace(/^```[a-z]*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
}

function parseJson<T>(val: unknown): T | null {
  if (!val) return null;
  if (typeof val === 'object') return val as T;
  try { return JSON.parse(stripCodeFences(val as string)) as T; } catch { return null; }
}

// ── Constants ─────────────────────────────────────────────────────────────────

const LEAD_LIMIT      = parseInt(process.env.SCHEDULER_LEAD_LIMIT ?? '10', 10);
const INTER_LEAD_DELAY = parseInt(process.env.INTER_LEAD_DELAY_MS ?? '3000', 10);

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    if (typeof e['message'] === 'string') return e['message'];
    return JSON.stringify(e);
  }
  return String(error);
}

async function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Fetch eligible leads via RPC ──────────────────────────────────────────────

async function getEligibleLeads(): Promise<ClosedLostEligibleLead[]> {
  const { data, error } = await supabase.rpc('cl_get_eligible_leads', { p_limit: LEAD_LIMIT });
  if (error) {
    logger.error('closedLostScheduler: cl_get_eligible_leads failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as ClosedLostEligibleLead[]) ?? [];
}

// ── Unlock lead ───────────────────────────────────────────────────────────────

async function unlockLead(leadId: string): Promise<void> {
  const { error } = await supabase.rpc('cl_unlock_lead', { p_lead_id: leadId });
  if (error) {
    logger.warn('closedLostScheduler: cl_unlock_lead failed', { leadId, error });
  }
}

// ── Advance lead to next step ─────────────────────────────────────────────────

async function advanceLead(
  leadId: string,
  nextOutreachJson: Record<string, unknown>,
  nextOutreachAt: Date,
): Promise<void> {
  const { error } = await supabase.rpc('cl_advance_lead', {
    p_lead_id:            leadId,
    p_next_outreach_json: nextOutreachJson,
    p_next_outreach_at:   nextOutreachAt.toISOString(),
  });
  if (error) {
    logger.error('closedLostScheduler: cl_advance_lead failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

// ── Complete lead ─────────────────────────────────────────────────────────────

async function completeLead(leadId: string): Promise<void> {
  const { error } = await supabase.rpc('cl_complete_lead', { p_lead_id: leadId });
  if (error) {
    logger.error('closedLostScheduler: cl_complete_lead failed', { leadId, error });
  }
}

// ── Find next step in stored full_schedule ────────────────────────────────────

function findNextStepInStoredSchedule(
  fullSchedule: ScheduleStep[],
  currentStepNumber: number,
): ScheduleStep | null {
  const sorted = [...fullSchedule].sort((a, b) => a.step - b.step);
  return sorted.find((s) => s.step > currentStepNumber) ?? null;
}

// ── Build lead row for sequence generator ────────────────────────────────────

function buildLeadRow(lead: ClosedLostEligibleLead): ClosedLostLeadRow {
  return {
    id:                    lead.lead_id,
    contact_name:          lead.contact_name,
    email:                 lead.email,
    company_name:          lead.company_name,
    hubspot_contact_vid:   lead.hubspot_contact_vid,
    hubspotContactSummary: lead.hubspot_contact_summary,
    cl_deal_lost_reason:   lead.cl_deal_lost_reason,
    cl_deal_name:          lead.cl_deal_name,
    cl_last_name:          lead.cl_last_name,
    cl_close_date:         lead.cl_close_date,
    cl_rep_name:           lead.cl_rep_name,
    cl_latest_traffic_source: lead.cl_latest_traffic_source,
  };
}

// ── Process single lead ───────────────────────────────────────────────────────

async function processClosedLostLead(lead: ClosedLostEligibleLead): Promise<void> {
  const leadId = lead.lead_id;
  logger.info('closedLostScheduler: processing lead', {
    leadId, company: lead.company_name, email: lead.email,
  });

  const nextOutreachJson = parseJson<Record<string, unknown>>(lead.next_outreach_json) ?? {};
  const stepKey          = String(nextOutreachJson['action'] ?? '');
  const stepNumber       = parseInt(String(nextOutreachJson['step'] ?? '0'), 10);

  if (!stepKey) {
    logger.warn('closedLostScheduler: no action in next_outreach_json', { leadId });
    await unlockLead(leadId);
    return;
  }

  // Gate: if a human already engaged on any closed-lost call, stop the cadence
  const { data: humanLog } = await supabase
    .from('closed_lost_outreach_logs')
    .select('id')
    .eq('lead_id', leadId)
    .like('status', 'human_%')
    .limit(1)
    .maybeSingle();
  if (humanLog) {
    logger.info('closedLostScheduler: human already engaged - completing closed-lost cadence', { leadId, stepKey });
    await completeLead(leadId);
    return;
  }

  // Cross-channel reply guard: skip if lead already replied on email, or is in active SMS chatback
  const { data: replyFlags } = await supabase
    .from('leads')
    .select('email_replied_to, sms_replied_to_or_not, cl_chatback_followup_active')
    .eq('id', leadId)
    .single();
  const rf = replyFlags as { email_replied_to: boolean | null; sms_replied_to_or_not: boolean | null; cl_chatback_followup_active: boolean | null } | null;
  if (rf?.email_replied_to) {
    logger.info('closedLostScheduler: lead replied to email - stopping cadence', { leadId, stepKey });
    await completeLead(leadId);
    return;
  }
  if (rf?.sms_replied_to_or_not && rf.cl_chatback_followup_active) {
    logger.info('closedLostScheduler: lead in active SMS chatback - skipping step', { leadId, stepKey });
    await unlockLead(leadId);
    return;
  }

  // Gate: skip if lead has a future appointment already booked (re-booking complete)
  const { data: apptRow } = await supabase
    .from('leads')
    .select('appointment_booked_for')
    .eq('id', leadId)
    .single();
  const apptFor = (apptRow as { appointment_booked_for: string | null } | null)?.appointment_booked_for ?? null;
  if (apptFor && new Date(apptFor) > new Date()) {
    logger.info('closedLostScheduler: lead has future appointment - completing cadence', { leadId, stepKey, appointmentBookedFor: apptFor });
    await completeLead(leadId);
    return;
  }

  // On first step, generate sequences first
  if (stepKey === 'call_1') {
    logger.info('closedLostScheduler: generating sequences for first step', { leadId });
    try {
      const sequences = await generateClosedLostSequences(buildLeadRow(lead));
      if (!sequences) {
        // lead was skipped by AI
        logger.info('closedLostScheduler: lead skipped by AI - outreach stopped', { leadId });
        return; // cl_skip_lead was already called inside generator
      }
    } catch (genErr) {
      logger.error('closedLostScheduler: sequence generation failed', {
        leadId, error: getErrorMessage(genErr),
      });
      await notifyError({
        type:   'ClosedLost - Sequence Generation Failed',
        leadId,
        error:  new Error(getErrorMessage(genErr)),
      });
      await unlockLead(leadId);
      return;
    }
  }

  // Parse stored outreach_plan to get full_schedule
  const outreachPlan   = parseJson<OutreachPlan>(lead.outreach_plan);
  const fullSchedule   = outreachPlan?.full_schedule ?? [];

  // Determine channel from action prefix
  const actionPrefix = stepKey.split('_')[0] ?? '';

  try {
    if (actionPrefix === 'call') {
      if (!isWithinCallWindow()) {
        logger.info('closedLostScheduler: outside call window, skipping call step', { leadId, stepKey });
        await unlockLead(leadId);
        return;
      }
      const callsToday = await countDialsToday(leadId);
      if (callsToday >= 1) {
        logger.info('closedLostScheduler: daily call limit reached, deferring to tomorrow', { leadId, stepKey });
        await insertClosedLostLog({ lead_id: leadId, step_key: stepKey, channel: 'call', status: 'skipped_daily_limit' });
        await advanceLead(leadId, nextOutreachJson, new Date(Date.now() + 24 * 60 * 60 * 1000));
        return;
      }
      await sendClosedLostCall(leadId, stepKey, false);

    } else if (actionPrefix === 'text') {
      if (!isWithinSmsWindow()) {
        logger.info('closedLostScheduler: outside SMS window, skipping SMS step', { leadId, stepKey });
        await unlockLead(leadId);
        return;
      }
      const smsToday = await countSmsToday(leadId);
      if (smsToday >= 1) {
        logger.info('closedLostScheduler: daily SMS limit reached, deferring to tomorrow', { leadId, stepKey });
        await insertClosedLostLog({ lead_id: leadId, step_key: stepKey, channel: 'sms', status: 'skipped_daily_limit' });
        await advanceLead(leadId, nextOutreachJson, new Date(Date.now() + 24 * 60 * 60 * 1000));
        return;
      }

      // Map text_N to sms_N from generated sequences
      const { data: seqRow, error: seqErr } = await supabase
        .from('closed_lost_generated_sequences')
        .select('sms_1, sms_2, sms_3, sms_4')
        .eq('lead_id', leadId)
        .maybeSingle();
      if (seqErr) {
        logger.error('closedLostScheduler: SMS sequence fetch failed', { leadId, stepKey, error: seqErr.message });
      }

      const smsIndex   = stepKey.replace('text_', 'sms_');
      const smsBody    = seqRow ? (seqRow as Record<string, string | null>)[smsIndex] ?? '' : '';

      if (!smsBody) {
        logger.warn('closedLostScheduler: no SMS body found for step', { leadId, stepKey });
        await insertClosedLostLog({ lead_id: leadId, step_key: stepKey, channel: 'sms', status: 'skipped_no_body' });
      } else {
        await sendClosedLostSms(
          { id: leadId, phone: lead.phone, email: lead.email, contact_name: lead.contact_name, company_name: lead.company_name },
          smsBody,
          stepKey,
        );
      }

    } else if (actionPrefix === 'email') {
      if (!isWithinSmsWindow()) {
        logger.info('closedLostScheduler: outside email window (10am-6pm business time), skipping email step', { leadId, stepKey, businessTime: localTimeLabel() });
        await unlockLead(leadId);
        return;
      }
      // Fetch sequences
      const { data: seqRow, error: emailSeqErr } = await supabase
        .from('closed_lost_generated_sequences')
        .select('email1_subject, email1_body, email2_body, email3_body, email4_body')
        .eq('lead_id', leadId)
        .maybeSingle();
      if (emailSeqErr) {
        logger.error('closedLostScheduler: email sequence fetch failed', { leadId, stepKey, error: emailSeqErr.message });
      }

      const sequences = seqRow
        ? {
            email1_subject: (seqRow as Record<string, string | null>)['email1_subject'] ?? '',
            email1_body:    (seqRow as Record<string, string | null>)['email1_body'] ?? '',
            email2_body:    (seqRow as Record<string, string | null>)['email2_body'] ?? '',
            email3_body:    (seqRow as Record<string, string | null>)['email3_body'] ?? '',
            email4_body:    (seqRow as Record<string, string | null>)['email4_body'] ?? '',
          }
        : { email1_subject: '', email1_body: '', email2_body: '', email3_body: '', email4_body: '' };

      await enrollClosedLostInInstantly(
        { id: leadId, email: lead.email, contact_name: lead.contact_name, company_name: lead.company_name, cl_last_name: lead.cl_last_name },
        sequences,
        stepKey,
      );

    } else {
      logger.warn('closedLostScheduler: unknown action prefix', { leadId, stepKey, actionPrefix });
      await unlockLead(leadId);
      return;
    }

    // Advance to next step using timestamps already stored in outreach_plan.full_schedule
    const nextStep = findNextStepInStoredSchedule(fullSchedule, stepNumber);
    if (!nextStep) {
      // Final step completed
      logger.info('closedLostScheduler: final step complete, completing lead', { leadId, stepKey });
      await completeLead(leadId);
      await insertClosedLostLog({
        lead_id:  leadId,
        step_key: stepKey,
        channel:  actionPrefix,
        status:   'sequence_completed',
        metadata: { note: 'All steps finished - lead marked complete' },
      });
    } else {
      const nextAt           = new Date(nextStep.scheduled_at_local);
      const nextOutreachData = { step: nextStep.step, action: nextStep.action };
      await advanceLead(leadId, nextOutreachData, nextAt);
      await insertClosedLostLog({
        lead_id:  leadId,
        step_key: stepKey,
        channel:  actionPrefix,
        status:   'step_advanced',
        metadata: { completedStep: stepKey, nextStep: nextStep.action, nextAt: nextAt.toISOString() },
      });
      logger.info('closedLostScheduler: advanced to next step', {
        leadId, nextStep: nextStep.action, nextAt: nextAt.toISOString(),
      });
    }

  } catch (err) {
    logger.error('closedLostScheduler: processLead failed', {
      leadId, stepKey, error: getErrorMessage(err),
    });
    await insertClosedLostLog({
      lead_id:       leadId,
      step_key:      stepKey,
      channel:       actionPrefix,
      status:        'failed',
      error_message: getErrorMessage(err),
    });
    await notifyError({
      type:   `ClosedLost - ${stepKey} Failed`,
      leadId,
      error:  new Error(getErrorMessage(err)),
    });
    await unlockLead(leadId);
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function processClosedLostBatch(): Promise<void> {
  logger.info('closedLostScheduler: tick started', { businessTime: localTimeLabel() });

  let leads: ClosedLostEligibleLead[];
  try {
    leads = await getEligibleLeads();
  } catch (err) {
    logger.error('closedLostScheduler: getEligibleLeads failed', { error: getErrorMessage(err) });
    return;
  }

  logger.info('closedLostScheduler: eligible leads', { count: leads.length });

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i]!;
    try {
      await processClosedLostLead(lead);
    } catch (err) {
      logger.error('closedLostScheduler: unhandled error for lead', {
        leadId: lead.lead_id, error: getErrorMessage(err),
      });
      await unlockLead(lead.lead_id);
    }
    if (i < leads.length - 1) {
      await delay(INTER_LEAD_DELAY);
    }
  }

  logger.info('closedLostScheduler: tick complete', { processed: leads.length });
}
