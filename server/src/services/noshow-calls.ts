import axios, { AxiosError } from 'axios';
import { supabase } from '../db/client';
import {
  fetchCalComAvailability,
  getHubSpotOwnerForLead,
  getCalComEventTypeId,
  getCalComBookingLink,
} from './cal-com';
import { logCallActivity, updateContactProperties } from './hubspot';
import { generateNoshowSequences } from './noshow-sequence-generator';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';
import { BUSINESS_TIMEZONE, REP_NAME } from './business-config';
import { AI_DISCLOSURE } from '../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface NoshowCallResult {
  callId: string;
  status: string;
}

interface NoshowLeadRow {
  id: string;
  phone: string | null;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  appointment_booked_for: string | null;
  conversation: string | null;
  website: string | null;
  lead_campaign_type: string | null;
}

// ── Date / time helpers (business time zone) ─────────────────────────────────────

function formatDateWithOrdinal(): string {
  const now = new Date();
  const day = parseInt(now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, day: 'numeric' }), 10);
  const month = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, month: 'long' });
  const year  = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, year:  'numeric' });
  const suffix = day === 1 || day === 21 || day === 31 ? 'st'
    : day === 2 || day === 22 ? 'nd'
    : day === 3 || day === 23 ? 'rd' : 'th';
  return `${month} ${day}${suffix}, ${year}`;
}

function formatDayOfWeek(): string {
  return new Date().toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'long' });
}

function formatTime(): string {
  return new Date().toLocaleTimeString('en-US', { timeZone: BUSINESS_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: true });
}

function getTimeGreeting(): string {
  const hour = parseInt(new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, hour: 'numeric', hour12: false }), 10);
  return hour < 12 ? 'Good Morning!' : hour < 17 ? 'Good Afternoon!' : 'Good Evening!';
}

function getTwoWorkingDays(): string {
  const now = new Date();
  const localDateStr = now.toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  const [month, day, year] = localDateStr.split('/').map(Number);
  const localToday = new Date(year!, (month ?? 1) - 1, day!);
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const workDays: string[] = [];
  const cursor = new Date(localToday);
  while (workDays.length < 2) {
    cursor.setDate(cursor.getDate() + 1);
    const d = cursor.getDay();
    if (d !== 0 && d !== 6) workDays.push(DAY_NAMES[d] ?? '');
  }
  return `${workDays[0] ?? ''} or ${workDays[1] ?? ''}`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Steps 1 and 5 leave a voicemail; step 3 is a ghost call (empty string → hang up silently)
const VOICEMAIL_STEPS = new Set([1, 5]);

function callTypeLabel(stepNumber: number): string {
  if (stepNumber === 1) return 'VM Call 1';
  if (stepNumber === 3) return 'Ghost Call';
  if (stepNumber === 5) return 'VM Call 2';
  return `Call Step ${stepNumber}`;
}

// ── Ultravox helpers ──────────────────────────────────────────────────────────

const ULTRAVOX_RETRY_RE = /try.?again|rate.?limit|too.?many|wait|retry|busy|later|throttl|timeout|timed.?out/i;

function isRetryable(err: unknown): boolean {
  if (ULTRAVOX_RETRY_RE.test(getErrorMessage(err))) return true;
  if (err instanceof AxiosError) {
    const s = err.response?.status;
    if (s === 429 || s === 503) return true;
  }
  return false;
}

async function delayMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function postUltravoxCall(apiKey: string, agentId: string, payload: unknown): Promise<Record<string, unknown>> {
  assertSystemActive('noshow-calls:postUltravoxCall');
  const resp = await axios.post(`https://api.ultravox.ai/api/agents/${agentId}/calls`, payload, {
    headers: { 'X-API-Key': apiKey },
    timeout: 15000,
  });
  return resp.data as Record<string, unknown>;
}

// ── Lead fetch ────────────────────────────────────────────────────────────────

async function fetchLeadForNoshow(leadId: string): Promise<NoshowLeadRow | null> {
  const { data, error } = await supabase
    .from('leads')
    .select('id, phone, email, contact_name, company_name, hubspot_contact_vid, appointment_booked_for, conversation, website, lead_campaign_type')
    .eq('id', leadId)
    .single();
  if (error || !data) return null;
  return data as NoshowLeadRow;
}

// ── Campaign type tagging ─────────────────────────────────────────────────────

/**
 * On the very first no-show call, mark lead_campaign_type = 'Outbound No-Show Campaign'.
 * The Supabase DB trigger (trigger_sync_campaign_to_hubspot) will auto-sync to HubSpot.
 */
async function tagNoshowCampaign(lead: NoshowLeadRow): Promise<void> {
  if (lead.lead_campaign_type === 'Outbound No-Show Campaign') return; // already set
  const { error } = await supabase
    .from('leads')
    .update({ lead_campaign_type: 'Outbound No-Show Campaign' })
    .eq('id', lead.id);
  if (error) {
    logger.error('sendNoshowCall: lead_campaign_type update failed', { leadId: lead.id, error });
  } else {
    logger.info('sendNoshowCall: lead_campaign_type set to Outbound No-Show Campaign', { leadId: lead.id });
    // Also directly update HubSpot in case trigger is delayed/unavailable
    if (lead.hubspot_contact_vid) {
      updateContactProperties(lead.hubspot_contact_vid, {
        outbound_campaign: 'Outbound No-Show Campaign',
      }).catch((err: unknown) => {
        logger.warn('sendNoshowCall: HubSpot outbound_campaign update failed', {
          leadId: lead.id,
          error: getErrorMessage(err),
        });
      });
    }
  }
}

// ── sendNoshowCall ────────────────────────────────────────────────────────────

/**
 * Dispatch an Ultravox call for a no-show follow-up step.
 * - Uses NOSHOW_ULTRAVOX_AGENT_ID (dedicated no-show agent)
 * - Uses ULTRAVOX_FROM_NUMBER (same Telnyx MQL number as all outreach)
 * - On step 1: tags lead_campaign_type + syncs HubSpot outbound_campaign
 * - Logs call initiation to HubSpot and call_analytics
 */
export async function sendNoshowCall(
  leadId: string,
  stepNumber: number,
  noShowTableRowId: string,
): Promise<NoshowCallResult> {
  const apiKey     = process.env.ULTRAVOX_API_KEY;
  const agentId    = process.env.NOSHOW_ULTRAVOX_AGENT_ID;
  const fromNumber = process.env.ULTRAVOX_FROM_NUMBER;

  if (!apiKey || !agentId || !fromNumber) {
    throw new Error('Missing env vars: ULTRAVOX_API_KEY, NOSHOW_ULTRAVOX_AGENT_ID, ULTRAVOX_FROM_NUMBER');
  }

  const lead = await fetchLeadForNoshow(leadId);
  if (!lead) throw new Error(`sendNoshowCall: lead not found - id=${leadId}`);
  if (!lead.phone) throw new Error(`sendNoshowCall: lead has no phone - id=${leadId}`);

  logger.info('sendNoshowCall: initiating', {
    leadId, phone: lead.phone, stepNumber, noShowTableRowId,
    company: lead.company_name, email: lead.email,
  });

  // Tag campaign on every call (idempotent - skips if already set)
  await tagNoshowCampaign(lead);

  const noshowVid = lead.hubspot_contact_vid ?? '';
  if (!noshowVid) throw new Error(`sendNoshowCall: lead has no hubspot_contact_vid - id=${leadId}`);
  const noshowOwner = await getHubSpotOwnerForLead(noshowVid);
  const availabilityData = await fetchCalComAvailability(getCalComEventTypeId(noshowOwner));
  const bookingLink = getCalComBookingLink(noshowOwner);

  // Fetch AI-generated voicemail script for VM steps (steps 1 and 5); ghost call (step 3) gets ''
  let voicemailToLeave = '';
  if (VOICEMAIL_STEPS.has(stepNumber)) {
    try {
      const seqs = await generateNoshowSequences(noShowTableRowId, leadId);
      if (seqs) {
        voicemailToLeave = stepNumber === 1 ? seqs.voicemail_1_text : seqs.voicemail_2_text;
      }
    } catch (err) {
      logger.warn('sendNoshowCall: could not fetch voicemail script (using empty)', {
        leadId, stepNumber, error: getErrorMessage(err),
      });
    }
  }

  const fullName  = lead.contact_name ?? '';
  const firstName = fullName.trim().split(/\s+/)[0] ?? '';
  const todaysDay      = formatDayOfWeek();
  const timeGreeting   = getTimeGreeting();
  const currentTime    = formatTime();
  const currentDate    = formatDateWithOrdinal();
  const twoWorkingDays = getTwoWorkingDays();

  const templateContext = {

    // The voice agent prompt must include {{disclosure_rule}}.

    disclosure_rule: AI_DISCLOSURE,
    first_name:             firstName,
    full_name:              fullName,
    company_name:           lead.company_name ?? '',
    email:                  lead.email ?? '',
    website:                lead.website ?? '',
    appointment_booked_for: lead.appointment_booked_for ?? '',
    step_number:            String(stepNumber),
    noshow_table_row_id:    noShowTableRowId,
    lead_row_id:            lead.id,
    conversations_row_id:   lead.conversation ?? '',
    todays_day:             todaysDay,
    time_greeting:          timeGreeting,
    current_time:           currentTime,
    current_date:           currentDate,
    two_working_days:       twoWorkingDays,
    availability_data:      availabilityData || 'Not available',
    booking_link:           bookingLink,
    voicemail_to_leave:     voicemailToLeave,
    call_type:              'noshow_followup',
    voice_used:             REP_NAME,
  };

  const metadata = {
    lead_row_id:          lead.id,
    noshow_table_row_id:  noShowTableRowId,
    step_number:          String(stepNumber),
    email:                lead.email ?? '',
    company_name:         lead.company_name ?? '',
    call_type:            'noshow_followup',
    double_dial:          'false',
    voice_used:           REP_NAME,
  };

  const payload = {
    voice: process.env.ULTRAVOX_VOICE_ID || '00000000-0000-0000-0000-000000000008',
    voiceOverrides: {
      elevenLabs: {
        speed:           0.8,
        useSpeakerBoost: true,
        style:           0.2,
        similarityBoost: 0.65,
        stability:       0.55,
      },
    },
    medium: { telnyx: { outgoing: { to: lead.phone, from: fromNumber } } },
    templateContext,
    metadata,
  };

  let data: Record<string, unknown>;
  try {
    data = await postUltravoxCall(apiKey, agentId, payload);
  } catch (err) {
    if (isRetryable(err)) {
      logger.warn('sendNoshowCall: retryable error - retrying in 30 s', { leadId, error: getErrorMessage(err) });
      await delayMs(30_000);
      data = await postUltravoxCall(apiKey, agentId, payload);
    } else {
      logger.error('sendNoshowCall: failed', { leadId, stepNumber, error: getErrorMessage(err) });
      throw new Error(`sendNoshowCall failed: ${getErrorMessage(err)}`);
    }
  }

  const callId = ((data['callId'] ?? data['id']) as string) ?? '';
  const status  = (data['status'] as string) ?? 'initiated';

  logger.info('sendNoshowCall: call initiated successfully', {
    leadId, callId, stepNumber, status, phone: lead.phone,
    company: lead.company_name, availabilityFetched: !!availabilityData,
  });

  // ── Fire-and-forget DB + HubSpot updates ──────────────────────────────────
  void (async () => {
    const now = new Date().toISOString();

    // 1. Update no_show_followups: record call execution id
    const { error: nsfErr } = await supabase
      .from('no_show_followups')
      .update({
        n8n_noshow_followupcall_sending_execution_id: callId,
        last_followup_step: stepNumber,
        last_followup_at:   now,
        status:             'call_in_progress',
      })
      .eq('id', noShowTableRowId);
    if (nsfErr) {
      logger.warn('sendNoshowCall: no_show_followups update failed', { leadId, noShowTableRowId, error: nsfErr });
    }

    // 3. HubSpot: log call initiation activity
    if (lead.hubspot_contact_vid) {
      try {
        const label = callTypeLabel(stepNumber);
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `No-show ${label} - Initiated`,
          body:      `[No-show follow-up ${label}] Call initiated to ${lead.phone ?? 'unknown'} via Ultravox. Call ID: ${callId}`,
          direction: 'OUTBOUND',
          status:    'IN_PROGRESS',
          duration:  0,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `No-show ${label} - Initiated`,
        });
        logger.info('sendNoshowCall: HubSpot activity logged', { leadId, callId, stepNumber });
      } catch (hsErr) {
        logger.error('sendNoshowCall: HubSpot log failed (non-fatal)', { leadId, error: getErrorMessage(hsErr) });
      }
    }
  })();

  return { callId, status };
}
