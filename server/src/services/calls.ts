import axios, { AxiosError } from 'axios';
import type { Lead } from '../db/leads';
import { supabase } from '../db/client';
import {
  fetchCalComAvailability,
  getHubSpotOwnerForLead,
  getCalComEventTypeId,
  getCalComBookingLink,
} from './cal-com';
import { gatherLeadContext } from './hubspot-context';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';
import { BUSINESS_TIMEZONE, LEAD_SEGMENT, REP_NAME } from './business-config';
import { AI_DISCLOSURE } from '../config/business';

export interface CallResult {
  callId: string;
  /** @alias callId - kept for scheduler compatibility */
  ultravoxCallId: string;
  status: string;
}

// ── Date / time helpers (business time zone) ─────────────────────────────────────

function formatDateWithOrdinal(): string {
  const now = new Date();
  const day = parseInt(
    now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, day: 'numeric' }),
    10,
  );
  const month = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, month: 'long' });
  const year = now.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, year: 'numeric' });
  const suffix =
    day === 1 || day === 21 || day === 31 ? 'st'
    : day === 2 || day === 22 ? 'nd'
    : day === 3 || day === 23 ? 'rd'
    : 'th';
  return `${month} ${day}${suffix}, ${year}`;
}

function formatDayOfWeek(): string {
  return new Date().toLocaleDateString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'long',
  });
}

function formatTime(): string {
  return new Date().toLocaleTimeString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function getTimeGreeting(): string {
  const hourStr = new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    hour: 'numeric',
    hour12: false,
  });
  const hour = parseInt(hourStr, 10);
  if (hour < 12) return 'Good Morning!';
  if (hour < 17) return 'Good Afternoon!';
  return 'Good Evening!';
}

/**
 * Returns the next two working weekdays (Mon-Fri) from today in business time.
 * e.g. "Friday or Monday", "Monday or Tuesday"
 */
function getTwoWorkingDays(): string {
  const now = new Date();
  // Resolve today's calendar date in business time without timezone drift
  const localDateStr = now.toLocaleDateString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const [month, day, year] = localDateStr.split('/').map(Number);
  const localToday = new Date(year!, (month ?? 1) - 1, day!);

  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const workDays: string[] = [];
  const cursor = new Date(localToday);

  while (workDays.length < 2) {
    cursor.setDate(cursor.getDate() + 1);
    const d = cursor.getDay();
    if (d !== 0 && d !== 6) {
      workDays.push(DAY_NAMES[d] ?? '');
    }
  }
  return `${workDays[0] ?? ''} or ${workDays[1] ?? ''}`;
}

/** "call_1" → "initial", everything else → "followup" */
function getCallType(stepAction: string): string {
  return stepAction === 'call_1' ? 'initial' : 'followup';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Ultravox retryable-error detection ────────────────────────────────────────
// Matches Ultravox messages about rate limits / back-pressure / timeouts.
const ULTRAVOX_RETRY_RE =
  /try.?again|rate.?limit|too.?many|wait|retry|busy|later|throttl|timeout|timed.?out/i;

function isUltravoxRetryable(error: unknown): boolean {
  if (ULTRAVOX_RETRY_RE.test(getErrorMessage(error))) return true;
  if (error instanceof AxiosError) {
    const { status } = error.response ?? {};
    if (status === 429 || status === 503) return true;
    if (ULTRAVOX_RETRY_RE.test(JSON.stringify(error.response?.data ?? ''))) return true;
  }
  return false;
}

async function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Conversations row lookup ──────────────────────────────────────────────────
async function getConversationRowId(leadId: string): Promise<string> {
  try {
    const { data } = await supabase
      .from('conversations')
      .select('id')
      .eq('lead', leadId)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();
    return (data as { id?: string } | null)?.id ?? '';
  } catch {
    return '';
  }
}

// ── Low-level HTTP call to Ultravox ───────────────────────────────────────────
async function postUltravoxCall(
  apiKey: string,
  agentId: string,
  payload: unknown,
): Promise<Record<string, unknown>> {
  assertSystemActive('calls:postUltravoxCall');
  const response = await axios.post(
    `https://api.ultravox.ai/api/agents/${agentId}/calls`,
    payload,
    { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
  );
  return response.data as Record<string, unknown>;
}

// ── sendCall ──────────────────────────────────────────────────────────────────

export async function sendCall(lead: Lead, stepAction: string): Promise<CallResult> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  const agentId = process.env.ULTRAVOX_AGENT_ID;
  const fromNumber = process.env.ULTRAVOX_FROM_NUMBER;

  if (!apiKey || !agentId || !fromNumber) {
    throw new Error(
      'Missing Ultravox env vars: ULTRAVOX_API_KEY, ULTRAVOX_AGENT_ID, ULTRAVOX_FROM_NUMBER',
    );
  }

  logger.debug('sendCall', { leadId: lead.id, phone: lead.phone, stepAction });

  // Resolve HubSpot owner → cal.com event type → availability + booking link (must have vid)
  const hubspotVidForCall = lead.hubspot_contact_vid ?? '';
  if (!hubspotVidForCall) {
    throw new Error(`sendCall: lead has no hubspot_contact_vid - id=${lead.id}`);
  }
  const [conversationsRowId, hubspotCtx, callOwner] = await Promise.all([
    getConversationRowId(lead.id),
    gatherLeadContext(lead),
    getHubSpotOwnerForLead(hubspotVidForCall),
  ]);
  const availabilityData = await fetchCalComAvailability(getCalComEventTypeId(callOwner));
  const bookingLink = getCalComBookingLink(callOwner);

  const callType = getCallType(stepAction);
  // first_call_or_second: "2" only when the lead DB column is already 2 (set by call analysis)
  const firstCallOrSecond = String(lead.first_call_or_second === 2 ? 2 : 1);

  const fullName  = lead.contact_name ?? '';
  const firstName = fullName.trim().split(/\s+/)[0] ?? '';
  const lastName  = fullName.trim().split(/\s+/).slice(1).join(' ');

  const todaysDay      = formatDayOfWeek();
  const timeGreeting   = getTimeGreeting();
  const currentTime    = formatTime();
  const currentDate    = formatDateWithOrdinal();
  const twoWorkingDays = getTwoWorkingDays();

  const templateContext = {

    // The voice agent prompt must include {{disclosure_rule}}.

    disclosure_rule: AI_DISCLOSURE,
    // Lead identity
    email:                             lead.email ?? '',
    company_name:                      lead.company_name ?? '',
    full_name:                         fullName,
    first_name:                        firstName,
    last_name:                         lastName,
    // Call config
    call_type:                         callType,
    first_call_or_second:              firstCallOrSecond,
    lead_row_id:                       lead.id,
    conversations_row_id:              conversationsRowId,
    voice_used:                        REP_NAME,
    // Segment comes from LEAD_SEGMENT
    lead_type:                         LEAD_SEGMENT,
    industry_segment: LEAD_SEGMENT,
    // Time context (generated at send time, business time zone)
    todays_day:                        todaysDay,
    time_greeting:                     timeGreeting,
    current_time:                      currentTime,
    current_date:                      currentDate,
    two_working_days:                  twoWorkingDays,
    // Availability slots (only source of truth for scheduling)
    availability_data:                 availabilityData || 'Not available',
    booking_link:                      bookingLink,
    // Contact details
    website:                           lead.website ?? '',
    personal_phone_number:             lead.personal_phone_number ?? lead.phone ?? '',
    // HubSpot CRM context (background awareness for the agent)
    hubspot_contact_summary:           hubspotCtx.hubspot_contact_summary,
    rep_associated:                    hubspotCtx.rep_associated,
    rep_name:                          hubspotCtx.rep_name,
    rep_meeting_date:                  hubspotCtx.rep_meeting_date,
    latest_traffic_source:             hubspotCtx.latest_traffic_source,
    latest_traffic_source_drill_down_1: hubspotCtx.latest_traffic_source_drill_down_1,
    latest_traffic_source_drill_down_2: hubspotCtx.latest_traffic_source_drill_down_2,
    create_date:                       hubspotCtx.create_date,
    last_activity_date:                hubspotCtx.last_activity_date,
  };

  // metadata has a subset of fields (no name/phone/availability - those stay in templateContext only)
  const metadata = {
    email:                             lead.email ?? '',
    company_name:                      lead.company_name ?? '',
    website:                           lead.website ?? '',
    lead_row_id:                       lead.id,
    conversations_row_id:              conversationsRowId,
    voice_used:                        REP_NAME,
    industry_segment: LEAD_SEGMENT,
    double_dial:                       'true',
    first_call_or_second:              firstCallOrSecond,
    two_working_days:                  twoWorkingDays,
    time_greeting:                     timeGreeting,
    current_time:                      currentTime,
    current_date:                      currentDate,
    todays_day:                        todaysDay,
    call_type:                         callType,
  };

  const payload = {
    voice: process.env.ULTRAVOX_VOICE_ID || '00000000-0000-0000-0000-000000000008',
    voiceOverrides: {
      elevenLabs: {
        speed:          0.8,
        useSpeakerBoost: true,
        style:          0.2,
        similarityBoost: 0.65,
        stability:      0.55,
      },
    },
    templateContext,
    metadata,
    medium: {
      telnyx: {
        outgoing: {
          to:   lead.phone ?? '',
          from: fromNumber,
        },
      },
    },
  };

  let data: Record<string, unknown> | undefined;
  const MAX_RATE_LIMIT_RETRIES = 3;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
    try {
      data = await postUltravoxCall(apiKey, agentId, payload);
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
      const httpStatus   = err instanceof AxiosError ? err.response?.status : undefined;
      const responseBody = err instanceof AxiosError ? (err.response?.data as unknown) : undefined;

      if (isUltravoxRetryable(err) && attempt < MAX_RATE_LIMIT_RETRIES) {
        logger.warn(`sendCall: rate-limited - waiting 15 s before retry ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}`, {
          leadId: lead.id, error: getErrorMessage(err), httpStatus, responseBody,
        });
        await delayMs(15_000);
        continue;
      }

      if (isUltravoxRetryable(err) && attempt === MAX_RATE_LIMIT_RETRIES) {
        logger.error('sendCall: all rate-limit retries exhausted', { leadId: lead.id, error: getErrorMessage(err), httpStatus, responseBody });
        void Promise.resolve(
          supabase.from('leads').update({
            status: 'rate_limited',
            error_details: getErrorMessage(err),
          }).eq('id', lead.id),
        ).catch(() => {});
        throw new Error(`sendCall rate_limited after ${MAX_RATE_LIMIT_RETRIES} retries: ${getErrorMessage(err)}`);
      }

      logger.error('sendCall failed', { leadId: lead.id, error: getErrorMessage(err), httpStatus, responseBody });
      void Promise.resolve(
        supabase.from('leads').update({
          status: 'Call Sending Errored',
          error_details: getErrorMessage(err),
        }).eq('id', lead.id),
      ).catch(() => {});
      throw new Error(`sendCall failed: ${getErrorMessage(err)}`);
    }
  }

  if (!data) {
    throw new Error('sendCall: no data returned after retries');
  }

  const callId = ((data['callId'] ?? data['id']) as string) ?? '';
  const status  = (data['status'] as string) ?? 'initiated';

  // Fire-and-forget: update leads table with call initiation data
  void (async () => {
    try {
      const now = new Date().toISOString();
      const localTimestamp = new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE });

      // Get existing timestamps array from DB first, then append
      const { data: currentLead } = await supabase
        .from('leads')
        .select('all_calls_sent_timestamps')
        .eq('id', lead.id)
        .single();

      const existingTimestamps = (currentLead as { all_calls_sent_timestamps?: Array<{ label: string; timestamp: string }> } | null)?.all_calls_sent_timestamps ?? [];
      const callLabel = `call_${(Array.isArray(existingTimestamps) ? existingTimestamps.length : 0) + 1}`;
      const updatedTimestamps = [...(Array.isArray(existingTimestamps) ? existingTimestamps : []), { label: callLabel, timestamp: now }];

      await supabase.from('leads').update({
        status: 'Call Initiated',
        first_call_sent_or_not: true,
        ...(lead.first_call_sent_at ? {} : { first_call_sent_at: now }),
        voice_used: REP_NAME,
        all_calls_sent_timestamps: updatedTimestamps,
        last_called_at: localTimestamp,
        ...(conversationsRowId ? { conversation: conversationsRowId } : {}),
      }).eq('id', lead.id);

      // Increment lead processing
      await supabase.rpc('increment_lead_processing', { p_lead_id: lead.id });
    } catch (updateErr: unknown) {
      logger.error('sendCall: post-call leads update failed (non-fatal)', {
        leadId: lead.id,
        error: updateErr instanceof Error ? updateErr.message : String(updateErr),
      });
    }
  })();

  return { callId, ultravoxCallId: callId, status };
}
