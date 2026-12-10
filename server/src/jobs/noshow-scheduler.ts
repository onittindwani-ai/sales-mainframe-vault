import { supabase } from '../db/client';
import { sendNoshowCall } from '../services/noshow-calls';
import { isWithinCallWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';

// ── Types ─────────────────────────────────────────────────────────────────────

interface DueNoshowCallRow {
  row_id: string;
  l_id: string;
  c_id: string;
  s_no: number;
  d_no: number;
  a_type: string;
  t_tz: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Core processor ────────────────────────────────────────────────────────────

/**
 * Called every minute by pg_cron via POST /api/scheduler/noshow-calls.
 * Uses get_due_no_show_followups_call RPC to atomically claim and dispatch
 * Ultravox calls for each eligible no-show follow-up step.
 */
export async function processNoshowCallsBatch(): Promise<void> {
  logger.debug('processNoshowCallsBatch: tick');

  // Gate: only place calls within 10am-6pm business time, Mon-Fri
  if (!isWithinCallWindow()) {
    logger.debug('processNoshowCallsBatch: outside call window, skipping', { businessTime: localTimeLabel() });
    return;
  }

  const { data: dueRows, error } = await supabase.rpc('get_due_no_show_followups_call');

  if (error) {
    logger.error('processNoshowCallsBatch: RPC failed', { error });
    return;
  }

  if (!dueRows || (dueRows as DueNoshowCallRow[]).length === 0) {
    logger.debug('processNoshowCallsBatch: no due call steps');
    return;
  }

  const rows = dueRows as DueNoshowCallRow[];
  logger.info('processNoshowCallsBatch: dispatching calls', { count: rows.length });

  for (const row of rows) {
    try {
      await processNoshowCallStep(row);
    } catch (err) {
      logger.error('processNoshowCallsBatch: step failed', {
        leadId: row.l_id,
        stepNumber: row.s_no,
        error: getErrorMessage(err),
      });
      void notifyError({ type: 'NoshowCallStepFailed', leadId: row.l_id, error: err });
    }
  }
}

async function processNoshowCallStep(row: DueNoshowCallRow): Promise<void> {
  const { data: leadFlags } = await supabase
    .from('leads')
    .select('chatback_followup_active, email_replied_to, appointment_booked_for, sms_replied_to_or_not, followup_call_human_pickup_detected, outreach_paused')
    .eq('id', row.l_id)
    .single();
  const flags = leadFlags as {
    chatback_followup_active: boolean | null;
    email_replied_to: boolean | null;
    appointment_booked_for: string | null;
    sms_replied_to_or_not: boolean | null;
    followup_call_human_pickup_detected: boolean | null;
    outreach_paused: boolean | null;
  } | null;

  if (flags?.outreach_paused === true) {
    logger.info('processNoshowCallStep: lead is emergency-paused - skipping', { leadId: row.l_id });
    return;
  }

  if (flags?.appointment_booked_for && new Date(flags.appointment_booked_for) > new Date()) {
    logger.info('processNoshowCallStep: lead has future appointment - skipping no-show call', { leadId: row.l_id });
    return;
  }
  if (flags?.followup_call_human_pickup_detected) {
    logger.info('processNoshowCallStep: human pickup already detected - skipping no-show call', { leadId: row.l_id });
    return;
  }
  if (flags?.chatback_followup_active) {
    logger.info('processNoshowCallStep: lead in active chatback - skipping no-show call', { leadId: row.l_id });
    return;
  }
  if (flags?.email_replied_to) {
    logger.info('processNoshowCallStep: lead replied to email - skipping no-show call', { leadId: row.l_id });
    return;
  }
  if (flags?.sms_replied_to_or_not) {
    logger.info('processNoshowCallStep: lead replied to MQL SMS - skipping no-show call', { leadId: row.l_id });
    return;
  }

  // sendNoshowCall handles call_analytics insert + no_show_followups update + HubSpot logging
  const result = await sendNoshowCall(row.l_id, row.s_no, row.row_id);

  logger.info('processNoshowCallStep: done', {
    leadId: row.l_id,
    callId: result.callId,
    stepNumber: row.s_no,
  });
}
