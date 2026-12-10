import axios from 'axios';
import { supabase } from '../db/client';
import { logger } from '../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Pause a lead's Instantly email sequence by email address.
 * Finds the lead in Instantly then sets their status to "paused".
 * Entirely non-fatal - never throws.
 */
async function pauseInstantlyByEmail(email: string, leadId: string): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey || !email) return;

  try {
    const searchResp = await axios.get('https://api.instantly.ai/api/v2/leads', {
      params: { email, limit: 1 },
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 10000,
    });
    const items = (searchResp.data as { items?: Array<{ id?: string }> })?.items;
    const instantlyId = items?.[0]?.id;
    if (!instantlyId) {
      logger.debug('pauseInstantlyByEmail: lead not found in Instantly', { leadId, email });
      return;
    }
    await axios.patch(
      `https://api.instantly.ai/api/v2/leads/${instantlyId}`,
      { status: 'paused' },
      { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 },
    );
    logger.info('pauseInstantlyByEmail: lead paused in Instantly', { leadId, email, instantlyId });
  } catch (err) {
    logger.error('pauseInstantlyByEmail: failed (non-fatal)', { leadId, email, error: getErrorMessage(err) });
  }
}

/**
 * Pause a lead in Instantly by their stored Instantly lead ID.
 * Falls back to email search if ID not available.
 * Entirely non-fatal - never throws.
 */
async function pauseInstantlyById(instantlyLeadId: string, leadId: string): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey || !instantlyLeadId) return;

  try {
    await axios.patch(
      `https://api.instantly.ai/api/v2/leads/${instantlyLeadId}`,
      { status: 'paused' },
      { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 },
    );
    logger.info('pauseInstantlyById: lead paused in Instantly', { leadId, instantlyLeadId });
  } catch (err) {
    logger.error('pauseInstantlyById: failed (non-fatal)', { leadId, instantlyLeadId, error: getErrorMessage(err) });
  }
}

export interface StopSequencesParams {
  leadId: string;
  email?: string | null;
  instantlyLeadId?: string | null;
}

/**
 * Stop ALL follow-up sequences for a lead when they book an appointment.
 * Covers: MQL outreach, all chatback follow-ups (MQL/CL/Cold/Noshow),
 * booking link follow-ups, no-show sequence, and Instantly email campaigns.
 *
 * NEVER throws - this is called inside booking success paths and must not
 * block the booking confirmation from completing.
 */
export async function stopAllSequencesForAppointment(params: StopSequencesParams): Promise<void> {
  const { leadId, email, instantlyLeadId } = params;

  logger.info('stopAllSequencesForAppointment: stopping all follow-ups', { leadId });

  // Stop all DB follow-up flags in one atomic update
  const { error } = await supabase
    .from('leads')
    .update({
      // MQL outreach cadence - scheduler checks outreach_status = 'active'
      outreach_status: 'paused_appointment_booked',
      outreach_lock: false,
      followup_lock: false,
      // MQL chatback
      chatback_followup_active: false,
      // Closed-lost chatback
      cl_chatback_followup_active: false,
      // Cold SMS chatback + lock
      cold_sms_chatback_followup_active: false,
      cold_sms_lock: false,
      // No-show chatback (new columns)
      ns_chatback_followup_active: false,
      // No-show SMS sequence
      appointment_noshow_followup_sequence_active: false,
      // Booking link follow-up
      booking_link_sent: false,
      booking_deactivated: true,
    })
    .eq('id', leadId);

  if (error) {
    logger.error('stopAllSequencesForAppointment: DB update failed', { leadId, error });
    // Continue - Instantly pause still needs to run
  } else {
    logger.info('stopAllSequencesForAppointment: all follow-up flags stopped in DB', { leadId });
  }

  // Pause in Instantly - prefer stored ID, fall back to email search
  if (instantlyLeadId) {
    await pauseInstantlyById(instantlyLeadId, leadId);
  } else if (email) {
    await pauseInstantlyByEmail(email, leadId);
  }
}
