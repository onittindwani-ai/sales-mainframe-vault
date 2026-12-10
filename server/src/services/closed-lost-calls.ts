import axios, { AxiosError } from 'axios';
import { supabase } from '../db/client';
import {
  fetchCalComAvailability,
  getHubSpotOwnerForLead,
  getCalComEventTypeId,
  getCalComBookingLink,
} from './cal-com';
import { logCallActivity, updateContactProperties } from './hubspot';
import { insertClosedLostLog } from '../db/closed-lost-logs';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';
import { BUSINESS_TIMEZONE, LEAD_SEGMENT } from './business-config';
import { HUBSPOT_CAMPAIGN_VALUES } from '../config/business';
import { AI_DISCLOSURE } from '../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClosedLostCallResult {
  callId: string;
  status: string;
}

interface ClosedLostLeadForCall {
  id: string;
  phone: string | null;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  lead_campaign_type: string | null;
  cl_deal_lost_reason: string | null;
  cl_deal_name: string | null;
  cl_last_name: string | null;
  cl_close_date: string | null;
  cl_rep_name: string | null;
  hubspotContactSummary?: string | null;
}

// ── Date / time helpers (business time zone) ─────────────────────────────────────

function formatDateWithOrdinal(): string {
  const now = new Date();
  const day   = parseInt(now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, day: 'numeric' }), 10);
  const month = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, month: 'long' });
  const year  = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, year: 'numeric' });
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

function computeDealAgeDays(closeDateStr: string | null | undefined): number {
  if (!closeDateStr) return 0;
  try {
    const d = new Date(closeDateStr);
    if (isNaN(d.getTime())) return 0;
    return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
  } catch { return 0; }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

async function postUltravoxCall(
  apiKey: string,
  agentId: string,
  payload: unknown,
): Promise<Record<string, unknown>> {
  assertSystemActive('closed-lost-calls:postUltravoxCall');
  const resp = await axios.post(
    `https://api.ultravox.ai/api/agents/${agentId}/calls`,
    payload,
    { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
  );
  return resp.data as Record<string, unknown>;
}

// ── Lead fetch ────────────────────────────────────────────────────────────────

async function fetchLeadForClosedLost(leadId: string): Promise<ClosedLostLeadForCall | null> {
  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, phone, email, contact_name, company_name, hubspot_contact_vid, lead_campaign_type, cl_deal_lost_reason, cl_deal_name, cl_last_name, cl_close_date, cl_rep_name, hubspotContactSummary',
    )
    .eq('id', leadId)
    .single();
  if (error || !data) return null;
  return data as ClosedLostLeadForCall;
}

// ── Campaign tagging ──────────────────────────────────────────────────────────

async function tagClosedLostCampaign(lead: ClosedLostLeadForCall): Promise<void> {
  if (lead.lead_campaign_type === 'Outbound Closed Lost Campaign') return;
  const { error } = await supabase
    .from('leads')
    .update({ lead_campaign_type: 'Outbound Closed Lost Campaign' })
    .eq('id', lead.id);
  if (error) {
    logger.error('sendClosedLostCall: lead_campaign_type update failed', { leadId: lead.id, error });
  } else {
    logger.info('sendClosedLostCall: lead_campaign_type set', { leadId: lead.id });
    if (lead.hubspot_contact_vid) {
      updateContactProperties(lead.hubspot_contact_vid, {
        outbound_campaign: HUBSPOT_CAMPAIGN_VALUES.closedLost,
      }).catch((err: unknown) => {
        logger.warn('sendClosedLostCall: HubSpot outbound_campaign update failed', {
          leadId: lead.id, error: getErrorMessage(err),
        });
      });
    }
  }
}

// ── sendClosedLostCall ────────────────────────────────────────────────────────

export async function sendClosedLostCall(
  leadId: string,
  stepKey: string,
  isDoubleDial = false,
): Promise<ClosedLostCallResult> {
  const apiKey     = process.env.ULTRAVOX_API_KEY;
  const agentId    = process.env.CLOSED_LOST_ULTRAVOX_AGENT_ID;
  const fromNumber = process.env.CLOSED_LOST_ULTRAVOX_FROM_NUMBER;

  if (!apiKey || !agentId || !fromNumber) {
    throw new Error('Missing env vars: ULTRAVOX_API_KEY, CLOSED_LOST_ULTRAVOX_AGENT_ID, CLOSED_LOST_ULTRAVOX_FROM_NUMBER');
  }

  const lead = await fetchLeadForClosedLost(leadId);
  if (!lead)        throw new Error(`sendClosedLostCall: lead not found - id=${leadId}`);
  if (!lead.phone)  throw new Error(`sendClosedLostCall: lead has no phone - id=${leadId}`);

  logger.info('sendClosedLostCall: initiating', {
    leadId, phone: lead.phone, stepKey, isDoubleDial,
    company: lead.company_name, email: lead.email,
  });

  // Tag campaign on step 1 call (idempotent)
  if (stepKey === 'call_1') {
    await tagClosedLostCampaign(lead);
  }

  const clVid = lead.hubspot_contact_vid ?? '';
  if (!clVid) throw new Error(`sendClosedLostCall: lead has no hubspot_contact_vid - id=${leadId}`);
  const clOwner = await getHubSpotOwnerForLead(clVid);
  const availabilityData = await fetchCalComAvailability(getCalComEventTypeId(clOwner));
  const bookingLink = getCalComBookingLink(clOwner);

  const fullName    = lead.contact_name ?? '';
  const firstName   = fullName.trim().split(/\s+/)[0] ?? '';
  const lastName    = lead.cl_last_name ?? fullName.trim().split(/\s+/).slice(1).join(' ');
  const dealAgeDays = computeDealAgeDays(lead.cl_close_date);

  const templateContext = {

    // The voice agent prompt must include {{disclosure_rule}}.

    disclosure_rule: AI_DISCLOSURE,
    first_name:                         firstName,
    last_name:                          lastName,
    full_name:                          fullName,
    email:                              lead.email ?? '',
    company_name:                       lead.company_name ?? '',
    rep_name:                           lead.cl_rep_name ?? '',
    lead_type:                          LEAD_SEGMENT,
    deal_lost_reason:                   lead.cl_deal_lost_reason ?? '',
    deal_age_days:                      String(dealAgeDays),
    close_date:                         lead.cl_close_date ?? '',
    availability_data:                  availabilityData || 'Not available',
    booking_link:                       bookingLink,
    current_time:                       formatTime(),
    current_date:                       formatDateWithOrdinal(),
    todays_day:                         formatDayOfWeek(),
    time_greeting:                      getTimeGreeting(),
    hubspot_contact_summary:            lead.hubspotContactSummary ?? '',
    call_type:                          'closed_lost',
  };

  const metadata = {
    lead_id:      lead.id,
    step_key:     stepKey,
    double_dial:  String(isDoubleDial),
    email:        lead.email ?? '',
    company_name: lead.company_name ?? '',
    call_type:    'closed_lost',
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

  const MAX_RETRIES      = 4;
  const RETRY_DELAY_MS   = 15_000;
  const PRE_CALL_DELAY_MS = 5_000;

  await delayMs(PRE_CALL_DELAY_MS); // mandatory 5s gap before every call attempt

  let data: Record<string, unknown> | undefined;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      data    = await postUltravoxCall(apiKey, agentId, payload);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || attempt === MAX_RETRIES) break;
      logger.warn(
        `sendClosedLostCall: retryable error attempt ${attempt + 1}/${MAX_RETRIES}, retrying in ${RETRY_DELAY_MS}ms`,
        { leadId, error: getErrorMessage(err) },
      );
      await delayMs(RETRY_DELAY_MS);
    }
  }

  if (!data) {
    const errMsg = lastErr ? getErrorMessage(lastErr) : 'No response from Ultravox';
    logger.error('sendClosedLostCall: all attempts failed', { leadId, stepKey, error: errMsg });
    throw lastErr instanceof Error ? lastErr : new Error(`sendClosedLostCall failed: ${errMsg}`);
  }

  const callData = data;
  const callId  = ((callData['callId'] ?? callData['id']) as string) ?? '';
  const status   = (callData['status'] as string) ?? 'initiated';

  logger.info('sendClosedLostCall: call initiated', {
    leadId, callId, stepKey, status, phone: lead.phone, isDoubleDial,
  });

  // Fire-and-forget: DB + HubSpot side effects
  void (async () => {
    const now = new Date().toISOString();

    // 1. closed_lost_outreach_logs row
    await insertClosedLostLog({
      lead_id:  leadId,
      step_key: stepKey,
      channel:  'call',
      status:   'initiated',
      metadata: { callId, isDoubleDial },
    });

    // 3. HubSpot activity
    if (lead.hubspot_contact_vid) {
      try {
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `Closed Lost Follow-up Call - ${stepKey} Initiated`,
          body:      `[Closed Lost - ${stepKey}] Call initiated to ${lead.phone ?? 'unknown'} via Ultravox. Call ID: ${callId}`,
          direction: 'OUTBOUND',
          status:    'IN_PROGRESS',
          duration:  0,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `Closed Lost Call ${stepKey} - Initiated`,
        });
      } catch (hsErr) {
        logger.error('sendClosedLostCall: HubSpot log failed (non-fatal)', { leadId, error: getErrorMessage(hsErr) });
      }
    }
  })();

  return { callId, status };
}
