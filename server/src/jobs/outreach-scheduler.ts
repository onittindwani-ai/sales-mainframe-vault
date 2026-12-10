import {
  lockAndGetLeads,
  advanceLeadOutreach,
  releaseLeadLock,
  completeLeadOutreach,
  Lead,
} from '../db/leads';
import { logOutreachAttempt } from '../db/mql-logs';
import { getEmailCampaignByLeadType } from '../db/mql-sequences';
import { getGeneratedSequence } from '../db/generated-sequences';
import { parseNextStep, findNextStep, getActionType, OutreachStep } from '../utils/schedule';
import { sendCall, CallResult } from '../services/calls';
import { sendSms, SmsResult, getOrGenerateSmsSequence } from '../services/sms';
import { addLeadToCampaign, EmailResult } from '../services/emails';
import { supabase } from '../db/client';
import { updateContactProperties } from '../services/hubspot';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { countCallsToday, isSameDayUTC } from '../utils/rate-limits';
import { isWithinSmsWindow, isWithinCallWindow, localTimeLabel } from '../utils/sms-window';
import { HUBSPOT_CAMPAIGN_VALUES } from '../config/business';

const SCHEDULER_LEAD_LIMIT = parseInt(
  process.env.SCHEDULER_LEAD_LIMIT ?? '10',
  10,
);
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;
// Stagger between leads to avoid bursting Ultravox/Telnyx rate limits
const INTER_LEAD_DELAY_MS = parseInt(
  process.env.INTER_LEAD_DELAY_MS ?? '3000',
  10,
);

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  // Handle Supabase error objects: { message, code, details, hint }
  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    if (typeof e['message'] === 'string') return e['message'];
    return JSON.stringify(e);
  }
  return String(error);
}

/**
 * Returns true if the error is a permanent failure that should never be retried.
 * HTTP 400 from Ultravox/Telnyx means the request itself is invalid (bad phone number,
 * missing fields, etc.) - retrying will never succeed.
 */
function isPermanentError(error: unknown): boolean {
  const msg = getErrorMessage(error).toLowerCase();
  return (
    msg.includes('status code 400') ||
    msg.includes('e.164') ||
    msg.includes('invalid phone') ||
    msg.includes('must be a valid')
  );
}

/**
 * Mark a lead as permanently errored - stop the scheduler from ever retrying it.
 */
async function markLeadPermanentlyFailed(leadId: string, reason: string): Promise<void> {
  await supabase.from('leads').update({
    outreach_status: 'error',
    outreach_lock: false,
    mql_last_error: reason,
  }).eq('id', leadId);
  logger.error('processLead: permanent failure - lead marked as error, will not retry', { leadId, reason });
}

async function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry<T>(
  fn: () => Promise<T>,
  attempts: number = MAX_RETRY_ATTEMPTS,
  delayMs: number = RETRY_DELAY_MS,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      logger.warn('withRetry: attempt failed', { attempt, attempts, error: getErrorMessage(err) });
      // HTTP 400 = permanent failure (bad phone, invalid input) - never retry
      if (isPermanentError(err)) throw err;
      if (attempt < attempts) {
        await delay(delayMs);
      }
    }
  }
  throw lastError;
}

async function dispatchCall(lead: Lead, step: OutreachStep): Promise<void> {
  // Gate: max 2 calls per day per lead (scheduled outreach + double-dial combined)
  const callsToday = countCallsToday(lead.all_calls_sent_timestamps);
  if (callsToday >= 2) {
    logger.warn('dispatchCall: daily call limit reached (2/day), skipping', {
      leadId: lead.id, action: step.action, callsToday,
    });
    await logOutreachAttempt({
      leadId: lead.id,
      leadPhone: lead.phone ?? undefined,
      leadEmail: lead.email ?? undefined,
      leadName: lead.contact_name ?? undefined,
      actionType: 'call',
      sequenceStep: step.action,
      status: 'skipped',
      errorMessage: 'Daily call limit (2/day) reached',
    });
    return;
  }

  const result: CallResult = await withRetry(() => sendCall(lead, step.action));
  await logOutreachAttempt({
    leadId: lead.id,
    leadPhone: lead.phone ?? undefined,
    leadEmail: lead.email ?? undefined,
    leadName: lead.contact_name ?? undefined,
    actionType: 'call',
    sequenceStep: step.action,
    status: 'sent',
    ultravoxCallId: result.ultravoxCallId,
  });
}

async function dispatchSms(lead: Lead, step: OutreachStep): Promise<void> {
  // Gate: max 1 initial outbound SMS per day per lead
  // (chatback replies are sent directly and are NOT subject to this gate)
  if (isSameDayUTC(lead.last_sms_sent)) {
    logger.warn('dispatchSms: daily SMS limit reached (1/day), skipping', {
      leadId: lead.id, action: step.action, last_sms_sent: lead.last_sms_sent,
    });
    await logOutreachAttempt({
      leadId: lead.id,
      leadPhone: lead.phone ?? undefined,
      leadEmail: lead.email ?? undefined,
      leadName: lead.contact_name ?? undefined,
      actionType: 'sms',
      sequenceStep: step.action,
      status: 'skipped',
      errorMessage: 'Daily SMS limit (1/day) reached',
    });
    return;
  }

  // text_4 through text_7 are not used in AI generation model
  const smsStep = step.action; // e.g. 'text_1', 'text_2', ...
  const stepNum = parseInt(smsStep.replace('text_', ''), 10);

  if (stepNum >= 4) {
    logger.info('dispatchSms: SMS text_4+ not used in AI generation model', { action: step.action, leadId: lead.id });
    await logOutreachAttempt({
      leadId: lead.id,
      leadPhone: lead.phone ?? undefined,
      leadEmail: lead.email ?? undefined,
      leadName: lead.contact_name ?? undefined,
      actionType: 'sms',
      sequenceStep: step.action,
      status: 'skipped',
      errorMessage: 'SMS text_4+ not used in AI generation model',
    });
    return;
  }

  let message: string;

  if (stepNum === 1) {
    const seqResult = await withRetry(() => getOrGenerateSmsSequence(lead));
    message = seqResult.sms1;
  } else if (stepNum === 2) {
    const seq = await getGeneratedSequence(lead.id);
    if (!seq || !seq.sms_2) {
      logger.warn('dispatchSms: sms_2 not available, skipping', { leadId: lead.id });
      await logOutreachAttempt({
        leadId: lead.id,
        leadPhone: lead.phone ?? undefined,
        leadEmail: lead.email ?? undefined,
        leadName: lead.contact_name ?? undefined,
        actionType: 'sms',
        sequenceStep: step.action,
        status: 'skipped',
        errorMessage: 'sms_2 not available in generated sequences',
      });
      return;
    }
    message = seq.sms_2;
  } else if (stepNum === 3) {
    const seq = await getGeneratedSequence(lead.id);
    if (!seq || !seq.sms_3) {
      logger.warn('dispatchSms: sms_3 not available, skipping', { leadId: lead.id });
      await logOutreachAttempt({
        leadId: lead.id,
        leadPhone: lead.phone ?? undefined,
        leadEmail: lead.email ?? undefined,
        leadName: lead.contact_name ?? undefined,
        actionType: 'sms',
        sequenceStep: step.action,
        status: 'skipped',
        errorMessage: 'sms_3 not available in generated sequences',
      });
      return;
    }
    message = seq.sms_3;
  } else {
    logger.warn('dispatchSms: unrecognized SMS step', { action: step.action, leadId: lead.id });
    return;
  }

  const result: SmsResult = await withRetry(() => sendSms(lead, message));

  // Update last_sms_sent so the daily gate works correctly on subsequent scheduler ticks
  void supabase
    .from('leads')
    .update({ last_sms_sent: new Date().toISOString() })
    .eq('id', lead.id)
    .then(({ error }) => {
      if (error) logger.warn('dispatchSms: failed to update last_sms_sent', { leadId: lead.id, error: error.message });
    });

  // Increment SMS analytics (fire-and-forget)
  void Promise.resolve(
    supabase.rpc('increment_sms_analytics', {
      p_date: new Date().toISOString().split('T')[0],
      p_messages_sent: 1,
    }),
  ).then(() => {}).catch((e: unknown) => {
    logger.warn('dispatchSms: increment_sms_analytics failed', { error: e instanceof Error ? e.message : String(e) });
  });

  await logOutreachAttempt({
    leadId: lead.id,
    leadPhone: lead.phone ?? undefined,
    leadEmail: lead.email ?? undefined,
    leadName: lead.contact_name ?? undefined,
    actionType: 'sms',
    sequenceStep: step.action,
    status: 'sent',
    telnyxMessageId: result.telnyxMessageId,
  });
}

async function dispatchEmail(lead: Lead, step: OutreachStep): Promise<void> {
  // email_2 through email_7 are handled by Instantly after email_1
  if (step.action !== 'email_1') {
    logger.info('dispatchEmail: skipping - Instantly handles after email_1', { action: step.action, leadId: lead.id });
    await logOutreachAttempt({
      leadId: lead.id,
      leadPhone: lead.phone ?? undefined,
      leadEmail: lead.email ?? undefined,
      leadName: lead.contact_name ?? undefined,
      actionType: 'email',
      sequenceStep: step.action,
      status: 'skipped',
      errorMessage: 'Handled by Instantly after email_1',
    });
    return;
  }

  const leadType = lead.mqlLeadNewOrExisting ?? 'new';
  const campaignRow = await getEmailCampaignByLeadType(leadType);
  if (!campaignRow || !campaignRow.instantly_campaign_id) {
    logger.warn('dispatchEmail: no campaign_id for lead type, skipping', { leadType, action: step.action });
    await logOutreachAttempt({
      leadId: lead.id,
      leadPhone: lead.phone ?? undefined,
      leadEmail: lead.email ?? undefined,
      leadName: lead.contact_name ?? undefined,
      actionType: 'email',
      sequenceStep: step.action,
      status: 'skipped',
      errorMessage: `No campaign_id for lead type: ${leadType}`,
    });
    return;
  }

  const result: EmailResult = await withRetry(() =>
    addLeadToCampaign(lead, campaignRow.instantly_campaign_id as string),
  );
  await logOutreachAttempt({
    leadId: lead.id,
    leadPhone: lead.phone ?? undefined,
    leadEmail: lead.email ?? undefined,
    leadName: lead.contact_name ?? undefined,
    actionType: 'email',
    sequenceStep: step.action,
    status: 'sent',
    instantlyLeadId: result.instantlyLeadId,
  });

  // Persist the Instantly lead ID so future PATCH calls can update the lead
  if (result.instantlyLeadId) {
    void supabase
      .from('leads')
      .update({ instantly_lead_id: result.instantlyLeadId })
      .eq('id', lead.id)
      .then(({ error }) => {
        if (error) {
          logger.warn('dispatchEmail: failed to save instantly_lead_id', {
            leadId: lead.id,
            error: error.message,
          });
        }
      });
  }
}

async function processLead(lead: Lead): Promise<void> {
  let step: OutreachStep | null = null;
  try {
    if (!lead.next_outreach_json) {
      const msg = 'next_outreach_json is null';
      logger.error('processLead: missing outreach json', { leadId: lead.id });
      await releaseLeadLock(lead.id, msg);
      await logOutreachAttempt({
        leadId: lead.id,
        actionType: 'call',
        sequenceStep: 'unknown',
        status: 'failed',
        errorMessage: msg,
      });
      await notifyError({ type: 'MissingOutreachJson', leadId: lead.id, error: msg });
      return;
    }

    // Validate lead type - skip leads that aren't new or existing
    const leadType = lead.mqlLeadNewOrExisting;
    if (leadType !== 'new' && leadType !== 'existing') {
      logger.warn('processLead: skipping lead with invalid mqlLeadNewOrExisting', { leadId: lead.id, leadType });
      await releaseLeadLock(lead.id, `Invalid mqlLeadNewOrExisting: ${leadType}`);
      return;
    }

    // Belt-and-suspenders: if paused after lock was acquired, release and skip
    if (lead.outreach_paused === true) {
      logger.info('processLead: lead is emergency-paused - releasing lock', { leadId: lead.id });
      await releaseLeadLock(lead.id, 'emergency paused');
      return;
    }

    step = parseNextStep(lead.next_outreach_json);
    if (!step) {
      const msg = 'Failed to parse next_outreach_json';
      logger.error('processLead: parse failed', { leadId: lead.id, json: lead.next_outreach_json });
      await releaseLeadLock(lead.id, msg);
      await logOutreachAttempt({
        leadId: lead.id,
        actionType: 'call',
        sequenceStep: 'unknown',
        status: 'failed',
        errorMessage: msg,
      });
      await notifyError({ type: 'ParseOutreachJsonFailed', leadId: lead.id, error: msg });
      return;
    }

    const actionType = getActionType(step.action);
    logger.info('processLead: dispatching', { leadId: lead.id, action: step.action, actionType });

    // HubSpot: set outbound_campaign on step 1 (first outreach for this MQL lead)
    if (step.step === 1 && lead.hubspot_contact_vid) {
      updateContactProperties(lead.hubspot_contact_vid, {
        outbound_campaign: HUBSPOT_CAMPAIGN_VALUES.mql,
      }).catch((err: unknown) => {
        logger.warn('processLead: HubSpot outbound_campaign update failed', {
          leadId: lead.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    // Gate: stop outreach cadence if lead has a future booked appointment
    // Past appointment_booked_for = no-show scenario - let outreach continue
    if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
      logger.info('processLead: future appointment booked - completing outreach cadence', {
        leadId: lead.id, appointmentBookedFor: lead.appointment_booked_for, step: step.action,
      });
      await completeLeadOutreach(lead.id, step.action);
      return;
    }

    // Gate: pause ALL outreach if lead has replied on any channel, a human picked up a call, or lead is in active chatback
    if (
      lead.sms_replied_to_or_not === true ||
      lead.email_replied_to === true ||
      lead.followup_call_human_pickup_detected === true ||
      lead.chatback_followup_active === true
    ) {
      logger.info('processLead: lead engaged - pausing cadence, chatback/rep active', {
        leadId: lead.id, action: step.action,
        smsReplied: lead.sms_replied_to_or_not,
        emailReplied: lead.email_replied_to,
        humanPickup: lead.followup_call_human_pickup_detected,
      });
      await supabase.from('leads').update({
        outreach_lock: false,
        next_outreach_at: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(),
      }).eq('id', lead.id);
      return;
    }

    if (actionType === 'call') {
      // Gate: call window 10am-6pm business time, Mon-Fri - hold lock-free so next tick retries
      if (!isWithinCallWindow()) {
        logger.info('processLead: outside call window (10am-6pm business time), releasing lock without advancing', {
          leadId: lead.id, action: step.action, businessTime: localTimeLabel(),
        });
        await releaseLeadLock(lead.id, 'outside call window');
        return;
      }
      await dispatchCall(lead, step);
    } else if (actionType === 'sms') {
      // Gate: SMS window 10am-6pm business time, Mon-Fri - hold lock-free so next tick retries
      if (!isWithinSmsWindow()) {
        logger.info('processLead: outside SMS window (10am-6pm business time), releasing lock without advancing', {
          leadId: lead.id, action: step.action, businessTime: localTimeLabel(),
        });
        await releaseLeadLock(lead.id, 'outside SMS window');
        return;
      }
      await dispatchSms(lead, step);
    } else {
      // Gate: email window 10am-6pm business time, Mon-Fri (same as call/SMS)
      if (!isWithinSmsWindow()) {
        logger.info('processLead: outside email window (10am-6pm business time), releasing lock without advancing', {
          leadId: lead.id, action: step.action, businessTime: localTimeLabel(),
        });
        await releaseLeadLock(lead.id, 'outside outreach window');
        return;
      }
      await dispatchEmail(lead, step);
    }

    const outreachPlan = lead.outreach_plan;
    if (outreachPlan) {
      const nextStep = findNextStep(outreachPlan, step.step);
      if (nextStep) {
        // If the next scheduled time is already in the past (e.g. old plan dates),
        // compute the original interval between steps and apply it from NOW.
        // This prevents the scheduler from firing all past-due steps back-to-back.
        const nextScheduledAt = new Date(nextStep.scheduled_at_local);
        const now = new Date();
        let nextAt: Date;
        if (nextScheduledAt <= now) {
          const currentStepTime = new Date(step.scheduled_at_local);
          const intervalMs = nextScheduledAt.getTime() - currentStepTime.getTime();
          nextAt = new Date(now.getTime() + Math.max(intervalMs, 0));
          logger.info('processLead: next step was in the past - rescheduling from now', {
            leadId: lead.id,
            nextStepAction: nextStep.action,
            originalScheduledAt: nextScheduledAt.toISOString(),
            rescheduledAt: nextAt.toISOString(),
            intervalMs,
          });
        } else {
          nextAt = nextScheduledAt;
        }
        await advanceLeadOutreach(
          lead.id,
          step.action,
          JSON.stringify(nextStep),
          nextAt,
        );
        logger.info('processLead: advanced', { leadId: lead.id, nextStep: nextStep.step });
      } else {
        await completeLeadOutreach(lead.id, step.action);
        logger.info('processLead: completed', { leadId: lead.id });
        // HubSpot: mark Closed Lost if no appointment was booked
        if (lead.hubspot_contact_vid && !lead.appointment_booked_for) {
          updateContactProperties(lead.hubspot_contact_vid, {
            outbound_campaign: HUBSPOT_CAMPAIGN_VALUES.closedLost,
          }).catch((err: unknown) => {
            logger.warn('processLead: HubSpot outbound_campaign closed_lost update failed', {
              leadId: lead.id,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      }
    } else {
      await completeLeadOutreach(lead.id, step.action);
      logger.info('processLead: completed (no plan)', { leadId: lead.id });
      // HubSpot: mark Closed Lost if no appointment was booked
      if (lead.hubspot_contact_vid && !lead.appointment_booked_for) {
        updateContactProperties(lead.hubspot_contact_vid, {
          outbound_campaign: HUBSPOT_CAMPAIGN_VALUES.closedLost,
        }).catch((err: unknown) => {
          logger.warn('processLead: HubSpot outbound_campaign closed_lost update failed', {
            leadId: lead.id,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }
  } catch (err) {
    const errMsg = getErrorMessage(err);
    logger.error('processLead: error', { leadId: lead.id, error: errMsg });
    await notifyError({ type: 'OutreachSchedulerLeadError', leadId: lead.id, action: step?.action, error: err });
    try {
      if (isPermanentError(err)) {
        // Permanent failure (e.g. invalid phone number) - stop all retries for this lead
        await markLeadPermanentlyFailed(lead.id, errMsg);
      } else {
        await releaseLeadLock(lead.id, errMsg);
      }
    } catch (releaseErr) {
      logger.error('processLead: failed to release lock', { leadId: lead.id, error: getErrorMessage(releaseErr) });
    }
  }
}

async function runScheduler(): Promise<void> {
  logger.debug('outreach-scheduler: tick');
  let leads: Lead[] = [];
  try {
    leads = await lockAndGetLeads(SCHEDULER_LEAD_LIMIT);
  } catch (err) {
    logger.error('outreach-scheduler: failed to lock leads', { error: getErrorMessage(err) });
    await notifyError({ type: 'OutreachSchedulerLockFailed', error: err });
    return;
  }

  if (leads.length === 0) {
    logger.debug('outreach-scheduler: no leads to process');
    return;
  }

  logger.info('outreach-scheduler: processing leads', { count: leads.length, interLeadDelayMs: INTER_LEAD_DELAY_MS });
  for (let i = 0; i < leads.length; i++) {
    await processLead(leads[i]!);
    if (i < leads.length - 1) {
      await delay(INTER_LEAD_DELAY_MS);
    }
  }
}

export { runScheduler };
