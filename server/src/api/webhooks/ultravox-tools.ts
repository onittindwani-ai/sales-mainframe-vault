import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import {
  fetchCalComAvailability,
  fetchExistingBookingTimes,
  bookViaCalComDirect,
  formatAppointmentTimeLocal,
  syncEmailToHubSpotBeforeBooking,
  updateHubSpotContactAfterBooking,
} from '../../services/cal-com';
import { triggerAttendanceManagement } from '../../services/appointment-booking';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import { getAiReply } from '../../services/ai';
import { logger } from '../../utils/logger';
import { AI_DISCLOSURE } from '../../config/business';

const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
// Base timezone of the booking calendar. All slot parsing, display and booking uses it.
const CALENDAR_TIMEZONE = BUSINESS_TIMEZONE;
const CAL_COM_API_BASE = 'https://api.cal.com/v2';
const CAL_COM_BOOKINGS_API_VERSION = '2026-02-25';
const CAL_COM_EVENT_TYPE_ID = Number(process.env.CAL_COM_EVENT_TYPE_ID || '0');

const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';
const BUSINESS_DESCRIPTION = process.env.BUSINESS_DESCRIPTION || '{business_description}';
const MEETING_LENGTH_MINUTES = process.env.MEETING_LENGTH_MINUTES || '30';
const VOICE_FORBIDDEN_WORDS = process.env.VOICE_FORBIDDEN_WORDS || 'quick, fast, brief';
const MEETING_JOIN_NOTE = process.env.MEETING_JOIN_NOTE || 'Remind the prospect this is a Google Meet — they should join from a desktop or laptop so they can see the live screen share. The Google Meet link is in their invite.';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── TTS time formatting ───────────────────────────────────────────────────────

const HOUR_WORDS = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];

function minuteToSpoken(min: number): string {
  const map: Record<number, string> = {
    5: 'oh five', 10: 'ten', 15: 'fifteen', 20: 'twenty',
    25: 'twenty five', 30: 'thirty', 35: 'thirty five',
    40: 'forty', 45: 'forty five', 50: 'fifty', 55: 'fifty five',
  };
  return map[min] ?? String(min);
}

function toTtsTimeString(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);

  const hourNum = parseInt(parts.find(p => p.type === 'hour')?.value ?? '12', 10);
  const minuteNum = parseInt(parts.find(p => p.type === 'minute')?.value ?? '00', 10);
  const period = (parts.find(p => p.type === 'dayPeriod')?.value ?? 'AM').toLowerCase();

  const hourWord = HOUR_WORDS[hourNum % 12] ?? String(hourNum);
  if (minuteNum === 0) return `${hourWord} ${period}`;
  return `${hourWord} ${minuteToSpoken(minuteNum)} ${period}`;
}

// Spoken zone label derived from the IANA zone name, for example "eastern".
function spokenZoneName(timezone: string, at: Date): string {
  const long = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'long' })
    .formatToParts(at)
    .find(p => p.type === 'timeZoneName')?.value ?? timezone;
  return long.replace(/(\s+(Standard|Daylight))?\s+Time$/i, '').toLowerCase();
}

// ── Alternatives spoken response ─────────────────────────────────────────────

async function generateAlternativesResponse(
  displaySlots: ParsedSlot[],
  requestedTimeDisplay: string,
  tzLabel: string,
): Promise<string> {
  const slotList = displaySlots.slice(0, 3).map(s => s.display).join(', ');

  if (!slotList) {
    return "I'm sorry, that time just became unavailable and I don't see any other open slots in the next fourteen days. Would you like me to have someone from our team follow up with you?";
  }

  const systemPrompt = [
    `You are a scheduling assistant for ${BUSINESS_NAME}, ${BUSINESS_DESCRIPTION}.`,
    "A prospect's requested appointment time just became unavailable.",
    'Apologize and offer the available alternatives.',
    'RULES:',
    AI_DISCLOSURE,
    '- 2-3 sentences maximum.',
    '- TTS FORMATTING: write times as lowercase spoken words ("two pm", "ten thirty am") — never "2:00 PM" or any numeric format.',
    '- Be warm and apologetic.',
    `- All times are in ${tzLabel}.`,
    `- STRICTLY FORBIDDEN: ${VOICE_FORBIDDEN_WORDS}.`,
    '- STRICTLY FORBIDDEN: never use em dashes (—), en dashes (–), or any long hyphen characters in your response. Replace with a comma, period, or reword the sentence.',
    '- No bullet points or markdown — plain spoken sentences only.',
  ].join('\n');

  const userMessage = [
    `The prospect requested: ${requestedTimeDisplay}`,
    `Available alternatives: ${slotList}`,
    'Generate a natural spoken response apologizing and offering these alternatives.',
  ].join('\n');

  try {
    const aiResult = await getAiReply([{ role: 'user', content: userMessage }], systemPrompt);
    return aiResult.reply.trim();
  } catch {
    return `I'm sorry, that time just became unavailable. The next available times are ${slotList}. Which of those works for you?`;
  }
}

// ── Pre-booking AI gate ───────────────────────────────────────────────────────

interface PreBookingGateResult {
  proceed: boolean;
  spokenResponse?: string;
}

async function runPreBookingGate(params: {
  callId: string;
  firstName: string;
  email: string;
  selectedTimeDisplay: string;
  timezone: string;
  leadStoredName?: string;
}): Promise<PreBookingGateResult> {
  // ── Fast-pass: if first name matches DB name (case-insensitive), skip AI entirely ──
  // Prevents infinite gate loops when prospects confirm in non-English languages
  // or with short affirmations that the AI gate misinterprets.
  if (params.leadStoredName) {
    const submittedNorm = params.firstName.toLowerCase().trim();
    const dbFirstWord = (params.leadStoredName.split(' ')[0] ?? '').toLowerCase().trim();
    if (submittedNorm === dbFirstWord) {
      return { proceed: true };
    }
  }

  const uvApiKey = process.env.ULTRAVOX_API_KEY ?? '';
  let transcript = '';

  try {
    const msgResp = await axios.get(
      `https://api.ultravox.ai/api/calls/${params.callId}/messages?pageSize=100`,
      { headers: { 'X-API-Key': uvApiKey }, timeout: 5000 },
    );
    const msgs = (msgResp.data as { results?: Array<{ role?: string; text?: string }> }).results ?? [];
    transcript = msgs
      .filter(m => m.text && (m.role === 'MESSAGE_ROLE_AGENT' || m.role === 'MESSAGE_ROLE_USER'))
      .map(m => `${m.role === 'MESSAGE_ROLE_AGENT' ? 'Agent' : 'Prospect'}: ${m.text}`)
      .join('\n');
  } catch {
    return { proceed: true };
  }

  if (!transcript) return { proceed: true };

  const systemPrompt = [
    'You are a booking confirmation checker for a phone call.',
    ...(params.leadStoredName ? [
      `The lead's name on file in our database is: "${params.leadStoredName}".`,
      '',
      'NAME MATCHING RULES — CRITICAL:',
      '- Phone call transcription is imperfect. Names are often misheard (e.g., "{FIRST_NAME}" may be heard as "{MISHEARD_FIRST_NAME}").',
      '- If the prospect SPELLED OUT their name letter by letter during the call, that is the definitive confirmation — use it.',
      '- If the transcript name phonetically resembles the DB name OR the booking name, treat it as a match.',
      '- Only flag a mismatch when the transcript clearly shows a completely different person.',
      '',
    ] : []),
    'Review the conversation and determine if the prospect has clearly confirmed:',
    '1. Their name (allow phonetic transcription variations — see name matching rules above)',
    '2. Their email address',
    '3. The specific appointment time they want',
    '',
    'Respond with EXACTLY one of:',
    'PROCEED — if all three are confirmed (apply name matching rules above)',
    'Or a short warm spoken question (1-2 sentences max) if something is genuinely unclear — this will be spoken aloud.',
    '',
    'RULES:',
    AI_DISCLOSURE,
    '- If outputting a spoken question, phrase it warmly — do NOT use words like "discrepancy", "inconsistency", or "mismatch".',
    '  Good example: "Just want to make sure I have your name right — is it [name]?"',
    '- TTS FORMATTING: write times as lowercase spoken words ("two pm") — never "2:00 PM".',
    `- STRICTLY FORBIDDEN: ${VOICE_FORBIDDEN_WORDS}.`,
    '- STRICTLY FORBIDDEN: never use em dashes (—), en dashes (–), or any long hyphen characters. Replace with a comma, period, or reword the sentence.',
    '- No bullet points or markdown.',
  ].join('\n');

  const userMessage = [
    'Booking details being submitted:',
    `- First name: ${params.firstName}`,
    ...(params.leadStoredName ? [`- Name on file in DB: ${params.leadStoredName}`] : []),
    `- Email: ${params.email}`,
    `- Time: ${params.selectedTimeDisplay}`,
    '',
    'Conversation transcript:',
    transcript,
    '',
    'Has the prospect clearly confirmed all details? Reply PROCEED or with a 1-2 sentence warm spoken question.',
  ].join('\n');

  try {
    const aiResult = await getAiReply([{ role: 'user', content: userMessage }], systemPrompt);
    const reply = aiResult.reply.trim();
    if (reply.toUpperCase().startsWith('PROCEED')) return { proceed: true };
    return { proceed: false, spokenResponse: reply };
  } catch {
    return { proceed: true };
  }
}

// ── Lead lookup ───────────────────────────────────────────────────────────────

interface LeadRecord {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  hubspot_contact_vid: string | null;
  company_name: string | null;
  appointment_booked_for: string | null;
  cal_com_booking_uid: string | null;
  hubspot_meeting_id: string | null;
  hubspot_meeting_link: string | null;
  outreach_status: string | null;
  lead_campaign_type: string | null;
}

async function findLeadByEmail(email: string): Promise<LeadRecord | null> {
  const { data: lead } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, hubspot_contact_vid, company_name, appointment_booked_for, cal_com_booking_uid, hubspot_meeting_id, hubspot_meeting_link, outreach_status, lead_campaign_type')
    .eq('email', email)
    .order('created_at', { ascending: false })
    .limit(1)
    .single();
  return (lead as LeadRecord | null) ?? null;
}

async function findLeadByCallId(callId: string): Promise<LeadRecord | null> {
  // Look up via mql_outreach_logs first (most reliable - logged at call dispatch time)
  const { data: logRow } = await supabase
    .from('mql_outreach_logs')
    .select('lead_id')
    .eq('ultravox_call_id', callId)
    .order('triggered_at', { ascending: false })
    .limit(1)
    .single();

  const leadId = logRow?.lead_id;

  if (!leadId) {
    // Fallback: check leads.ultravox_call_id directly (some flows write here)
    const { data: lead } = await supabase
      .from('leads')
      .select('id, contact_name, email, phone, hubspot_contact_vid, company_name, appointment_booked_for, cal_com_booking_uid, hubspot_meeting_id, hubspot_meeting_link, outreach_status, lead_campaign_type')
      .eq('ultravox_call_id', callId)
      .limit(1)
      .single();
    return (lead as LeadRecord | null) ?? null;
  }

  const { data: lead } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, hubspot_contact_vid, company_name, appointment_booked_for, cal_com_booking_uid, hubspot_meeting_id, hubspot_meeting_link, outreach_status, lead_campaign_type')
    .eq('id', leadId)
    .single();

  return (lead as LeadRecord | null) ?? null;
}

// ── Slot helpers ──────────────────────────────────────────────────────────────

interface ParsedSlot {
  iso: string;   // local datetime, "YYYY-MM-DDTHH:MM:SS" (no offset)
  display: string; // spoken form: weekday, date, time and zone label
}

/**
 * Convert the multi-line Cal.com availability text into a structured slot list.
 *
 * Input lines look like:
 *   "{Weekday}, {Month} {day}: 10:00 AM, 2:00 PM, 4:00 PM"
 *
 * Times are already in calendar local time (produced by fetchCalComAvailability).
 * They are parsed as calendar local, NOT via new Date(), which would read them in
 * the server's own timezone and shift every slot on a UTC host.
 *
 * Year rollover: if the parsed month/day appears to be in the past relative to
 * now, the year is advanced by 1.
 */
function parseAllSlots(availabilityText: string): ParsedSlot[] {
  const slots: ParsedSlot[] = [];
  const nowMs = Date.now();
  const currentYear = new Date().getFullYear();

  const MONTH_NUMS: Record<string, number> = {
    January: 1, February: 2, March: 3, April: 4, May: 5, June: 6,
    July: 7, August: 8, September: 9, October: 10, November: 11, December: 12,
  };

  for (const line of availabilityText.split('\n')) {
    // Skip header/blank lines
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const dayLabel = line.slice(0, colonIdx).trim();
    if (!dayLabel || dayLabel.startsWith('IMPORTANT')) continue;

    const timesPart = line.slice(colonIdx + 1);
    const times = timesPart.split(',').map(t => t.trim()).filter(Boolean);

    // Extract month name and day number from "Thursday, January 24" or "January 24"
    let monthNum: number | undefined;
    let dayNum: number | undefined;
    for (const [name, num] of Object.entries(MONTH_NUMS)) {
      const match = dayLabel.match(new RegExp(String.raw`\b${name}\s+(\d{1,2})\b`, 'i'));
      if (match) {
        monthNum = num;
        dayNum = parseInt(match[1]!, 10);
        break;
      }
    }
    if (!monthNum || !dayNum || isNaN(dayNum)) continue;

    for (const timeStr of times) {
      // Parse "10:00 AM" or "2:30 PM"
      const timeMatch = timeStr.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
      if (!timeMatch) continue;

      let hour = parseInt(timeMatch[1]!, 10);
      const minute = parseInt(timeMatch[2]!, 10);
      const period = timeMatch[3]!.toUpperCase();

      if (period === 'AM') {
        if (hour === 12) hour = 0;    // 12 AM = midnight
      } else {
        if (hour !== 12) hour += 12;  // PM, not noon
      }

      const mm  = String(monthNum).padStart(2, '0');
      const dd  = String(dayNum).padStart(2, '0');
      const hh  = String(hour).padStart(2, '0');
      const min = String(minute).padStart(2, '0');

      // Build the calendar local ISO and convert to UTC with the same helper used by
      // the booking endpoint - this is the only safe way to handle DST correctly.
      let calendarLocalIso = `${currentYear}-${mm}-${dd}T${hh}:${min}:00`;
      let utcMs = localTimeToUtcMs(calendarLocalIso, CALENDAR_TIMEZONE);

      if (isNaN(utcMs) || utcMs < nowMs) {
        // Year-rollover: slot appears to be in the past - try next year
        calendarLocalIso = `${currentYear + 1}-${mm}-${dd}T${hh}:${min}:00`;
        utcMs = localTimeToUtcMs(calendarLocalIso, CALENDAR_TIMEZONE);
        if (isNaN(utcMs) || utcMs < nowMs) continue;
      }

      const d = new Date(utcMs);

      // Calendar local ISO derived from the correct UTC ms - "YYYY-MM-DDTHH:MM:SS" no offset
      const iso = d.toLocaleString('sv-SE', { timeZone: CALENDAR_TIMEZONE }).replace(' ', 'T');

      // Voice-friendly display
      const dayInt = parseInt(
        d.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, day: 'numeric' }),
        10,
      );
      const suffix =
        dayInt === 1 || dayInt === 21 || dayInt === 31 ? 'st'
        : dayInt === 2 || dayInt === 22 ? 'nd'
        : dayInt === 3 || dayInt === 23 ? 'rd'
        : 'th';
      const weekday = d.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, weekday: 'long' });
      const month   = d.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, month: 'long' });
      const display = `${weekday}, ${month} ${dayInt}${suffix} at ${toTtsTimeString(d, CALENDAR_TIMEZONE)} ${spokenZoneName(CALENDAR_TIMEZONE, d)}`;

      slots.push({ iso, display });
    }
  }

  return slots;
}

// ── Slot timezone conversion ──────────────────────────────────────────────────
// Converts a calendar local slot to any target IANA timezone.
// iso → prospect's local datetime "YYYY-MM-DDTHH:MM:SS" (used in book_appointment)
// display → voice-friendly string in target timezone

function convertSlotToTimezone(calendarIso: string, targetTimezone: string): ParsedSlot {
  const utcMs = localTimeToUtcMs(calendarIso, CALENDAR_TIMEZONE);
  const d = new Date(utcMs);

  const localIso = d.toLocaleString('sv-SE', { timeZone: targetTimezone }).replace(' ', 'T');

  const dayInt = parseInt(
    d.toLocaleString('en-US', { timeZone: targetTimezone, day: 'numeric' }),
    10,
  );
  const suffix =
    dayInt === 1 || dayInt === 21 || dayInt === 31 ? 'st'
    : dayInt === 2 || dayInt === 22 ? 'nd'
    : dayInt === 3 || dayInt === 23 ? 'rd'
    : 'th';
  const weekday = d.toLocaleString('en-US', { timeZone: targetTimezone, weekday: 'long' });
  const month = d.toLocaleString('en-US', { timeZone: targetTimezone, month: 'long' });
  const tzShort = new Intl.DateTimeFormat('en-US', { timeZone: targetTimezone, timeZoneName: 'short' })
    .formatToParts(d)
    .find(p => p.type === 'timeZoneName')?.value ?? targetTimezone;

  return { iso: localIso, display: `${weekday}, ${month} ${dayInt}${suffix} at ${toTtsTimeString(d, targetTimezone)} ${tzShort.toLowerCase()}` };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tool 1 - POST /webhooks/tools/availability
// ─────────────────────────────────────────────────────────────────────────────
// Changed from GET to POST so that conversationHistory (large payload) is sent
// in the request body - avoids 414 URI Too Long errors on GET query strings.
//
// Ultravox parameters (all in Body):
//   call_id             - Automatic (Call ID)
//   callMetadata        - Automatic (Call Metadata)
//   conversationHistory - Automatic (Conversation History)
//   prospect_request    - Dynamic
//   timezone            - Dynamic

export async function handleCheckAvailability(req: Request, res: Response): Promise<void> {
  // Support both body (POST) and query (legacy GET) so nothing breaks
  const body = ((req.body ?? {}) as Record<string, unknown>);
  const q = req.query as Record<string, string>;
  const str = (key: string) =>
    (typeof body[key] === 'string' ? (body[key] as string) : q[key] ?? '').trim();

  const callId = str('call_id');
  const prospectRequest = str('prospect_request');
  const rawConversationHistory = str('conversationHistory');
  const rawTimezone = str('timezone');

  // Display timezone: defaults to the calendar zone; the AI passes the prospect's zone if detected
  const displayTimezone = rawTimezone && isValidTimezone(rawTimezone) ? rawTimezone : CALENDAR_TIMEZONE;

  logger.info('ultravox-tools:availability:request', {
    callId,
    prospectRequest,
    displayTimezone,
    hasConversationHistory: rawConversationHistory.length > 0,
  });

  if (!callId) {
    res.status(400).json({ error: 'call_id is required' });
    return;
  }

  try {
    // ── 0. Fetch conversation history from Ultravox API (server-side) ─────────
    // Always fetched server-side using call_id - no need for conversationHistory
    // Automatic param in Ultravox dashboard (avoids 414 URI Too Long entirely).
    let conversationHistory = rawConversationHistory; // fallback to param if provided
    if (callId && callId.length > 10) { // skip for fake test IDs like "test"
      try {
        const uvApiKey = process.env.ULTRAVOX_API_KEY ?? '';
        const msgResp = await axios.get(
          `https://api.ultravox.ai/api/calls/${callId}/messages?pageSize=100`,
          { headers: { 'X-API-Key': uvApiKey }, timeout: 5000 },
        );
        const msgs = (msgResp.data as { results?: Array<{ role?: string; text?: string }> }).results ?? [];
        conversationHistory = msgs
          .filter(m => (m.role === 'MESSAGE_ROLE_AGENT' || m.role === 'MESSAGE_ROLE_USER') && m.text)
          .map(m => JSON.stringify({ role: m.role === 'MESSAGE_ROLE_AGENT' ? 'agent' : 'user', text: m.text }))
          .join(',');
        conversationHistory = `[${conversationHistory}]`;
        logger.info('ultravox-tools:availability:conversation-fetched', {
          callId, messageCount: msgs.length,
        });
      } catch {
        // Non-fatal - proceed without history
        logger.warn('ultravox-tools:availability:conversation-fetch-failed', { callId });
      }
    }

    // ── 1. Lead lookup ────────────────────────────────────────────────────────
    const lead = await findLeadByCallId(callId);

    logger.info('ultravox-tools:availability:lead-lookup', {
      callId,
      found: lead !== null,
      leadId: lead?.id ?? null,
      hubspotVid: lead?.hubspot_contact_vid ?? null,
    });

    if (!lead) {
      logger.warn('ultravox-tools:availability:lead-lookup - not found, using default calendar', { callId });
    }

    // ── 2. Event type: single booking calendar ───────────────────────────────
    const eventTypeId = CAL_COM_EVENT_TYPE_ID;

    logger.info('ultravox-tools:availability:event-type', {
      leadId: lead?.id ?? null,
      eventTypeId,
    });

    // ── 3. Fetch Cal.com availability (all 14 days) ───────────────────────────
    const availabilityText = await fetchCalComAvailability(eventTypeId);
    const allSlots = parseAllSlots(availabilityText);

    // Cal.com already enforces business hours and minimum booking notice in its setup -
    // no additional hour or time-buffer filtering needed here.

    // Cross-validate against Cal.com bookings list to filter stale slots
    // that /v2/slots still shows due to eventual consistency lag with Google Calendar
    let crossValidatedSlots = allSlots;
    try {
      const bookedTimes = await fetchExistingBookingTimes(Date.now(), Date.now() + 14 * 24 * 60 * 60 * 1000);
      if (bookedTimes.size > 0) {
        crossValidatedSlots = allSlots.filter(s => {
          try {
            const slotUtcMs = localTimeToUtcMs(s.iso, CALENDAR_TIMEZONE);
            return !Array.from(bookedTimes).some(b => Math.abs(slotUtcMs - b) < 60 * 60 * 1000);
          } catch { return true; }
        });
        logger.info('ultravox-tools:availability:cross-validated', {
          callId, before: allSlots.length, after: crossValidatedSlots.length,
          filteredOut: allSlots.length - crossValidatedSlots.length,
        });
      }
    } catch { /* fail open - show all slots rather than none */ }

    // Convert slots to the prospect's display timezone (default: calendar zone)
    const displaySlots = displayTimezone === CALENDAR_TIMEZONE
      ? crossValidatedSlots
      : crossValidatedSlots.map(s => convertSlotToTimezone(s.iso, displayTimezone));

    // Count distinct days that have at least one slot
    const daysWithSlots = new Set(displaySlots.map(s => s.iso.slice(0, 10))).size;

    logger.info('ultravox-tools:availability:cal-com-fetched', {
      leadId: lead?.id ?? null,
      displayTimezone,
      daysWithSlots,
      totalSlotsFound: displaySlots.length,
    });

    // ── 4. Build calendar local "now" string for the AI prompt ───────────────────────
    const calendarNow = new Date().toLocaleString('en-US', {
      timeZone: CALENDAR_TIMEZONE,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

    // ── 5. Generate spoken response via AI ────────────────────────────────────

    // Parse conversation history - prefer server-fetched (conversationHistory), fall back to raw param
    let conversationSummary = '';
    const historySource = conversationHistory || rawConversationHistory;
    if (historySource) {
      try {
        const parsed = JSON.parse(historySource) as Array<{ role?: string; text?: string }>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          conversationSummary = parsed
            .filter(m => m.role && m.text)
            .map(m => `${(m.role === 'agent' || m.role === 'MESSAGE_ROLE_AGENT') ? 'Agent' : 'Prospect'}: ${m.text}`)
            .join('\n');
        }
      } catch {
        conversationSummary = historySource.slice(0, 2000);
      }
    }

    // Long timezone label for the AI prompt
    const tzLabel = new Intl.DateTimeFormat('en-US', { timeZone: displayTimezone, timeZoneName: 'long' })
      .formatToParts(new Date())
      .find(p => p.type === 'timeZoneName')?.value ?? displayTimezone;

    const systemPrompt = [
      `You are a helpful scheduling assistant for ${BUSINESS_NAME}, ${BUSINESS_DESCRIPTION}.`,
      'Your job is to respond naturally and conversationally to a prospect\'s scheduling request during a phone call.',
      'RULES:',
      AI_DISCLOSURE,
      '- Keep your response to 2-4 sentences maximum.',
      `- All times are already given to you in ${tzLabel} — always say "${tzLabel}" when mentioning times.`,
      '- Be warm, friendly, and conversational — your response will be spoken aloud by a text-to-speech voice.',
      '- TTS FORMATTING — CRITICAL: Always write times as lowercase spoken words. Examples: "two pm", "ten am", "two thirty pm", "eleven fifteen am". Never write "2:00 PM", "2pm", "10:00 AM" or any numeric time format. Write all numbers and times as lowercase spoken words.',
      `- STRICTLY FORBIDDEN — never use any of these words or any variation of them in your response: ${VOICE_FORBIDDEN_WORDS}. The consultation appointments are ${MEETING_LENGTH_MINUTES}-minute sessions — never suggest or imply the call or meeting will be short or fast.`,
      '- STRICTLY FORBIDDEN — never use em dashes (—), en dashes (–), or any long hyphen characters in your response. They cause TTS to produce garbled audio. Replace with a comma, period, or reword the sentence.',
      '- If the prospect asked about a specific time/day:',
      '  (a) If that time IS available: confirm it and ask if they\'d like to book it.',
      '  (b) If that time is NOT available: say so clearly and offer 2-3 nearest alternatives.',
      '- If the prospect asked a general question (e.g. "what do you have this week?"):',
      '    list the next 3 available slots conversationally.',
      '- Never list more than 3 options.',
      '- CRITICAL: If the conversation history shows that certain slots were already offered and the prospect rejected or ignored them, do NOT offer those same slots again. Offer fresh alternatives instead.',
      '- Do not include any JSON, bullet points, or markdown — plain spoken sentences only.',
    ].join('\n');

    const availabilitySummary = displaySlots.length === 0
      ? 'No open slots in the next 14 days.'
      : displaySlots.map(s => s.display).join('\n');

    const userMessage = [
      `Current date and time in ${BUSINESS_TIMEZONE}: ${calendarNow}`,
      '',
      `Available appointment slots for the next 14 days (all times in ${tzLabel}):`,
      availabilitySummary,
      ...(conversationSummary ? [
        '',
        'Conversation so far (use this to avoid repeating already-rejected or already-discussed slots):',
        conversationSummary,
      ] : []),
      '',
      `The prospect just said: "${prospectRequest || 'Do you have any availability?'}"`,
      '',
      'Generate a natural spoken response that directly answers their request.',
    ].join('\n');

    logger.info('ultravox-tools:availability:ai-generating', {
      leadId: lead?.id ?? null,
      prospectRequest,
      conversationHistoryLines: conversationSummary ? conversationSummary.split('\n').length : 0,
      promptLength: userMessage.length,
    });

    const aiResult = await getAiReply(
      [{ role: 'user', content: userMessage }],
      systemPrompt,
    );

    const spokenResponse = aiResult.reply.trim();

    logger.info('ultravox-tools:availability:ai-response', {
      leadId: lead?.id ?? null,
      responseLength: spokenResponse.length,
      spokenResponsePreview: spokenResponse.slice(0, 100),
    });

    const availableSlots = displaySlots.map(s => ({ display: s.display, iso: s.iso }));

    logger.info('ultravox-tools:availability:success', {
      callId,
      leadId: lead?.id ?? null,
      slotsReturned: availableSlots.length,
      availableSlots,
    });

    res.json({ response: spokenResponse, slots: availableSlots });
  } catch (err) {
    logger.error('ultravox-tools:availability:error', { callId, error: getErrorMessage(err) });
    res.status(500).json({ error: 'Open times could not be loaded. Please try again shortly.' });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tool 2 - POST /webhooks/tools/book-appointment
// ─────────────────────────────────────────────────────────────────────────────
//
// Ultravox parameters:
//   call_id       - Automatic (Ultravox system provides this)
//   callMetadata  - Automatic (Call Metadata - contains dispatch-time templateContext)
//                   Used as lead lookup fallback when call_id lookup fails.
//                   Key used: callMetadata.email (the lead's DB email from dispatch)
//   selected_time - Dynamic - the agreed time as LOCAL clock time "YYYY-MM-DDTHH:MM:SS"
//                   NO timezone offset. This is the time the prospect said.
//                   Example: "2030-01-15T10:00:00" means 10 AM in their timezone.
//   timezone      - Dynamic - IANA timezone the prospect is in.
//                   AI must send this. Defaults to BUSINESS_TIMEZONE if unknown.
//                   Any IANA timezone name is accepted.
//   first_name    - Dynamic (confirmed first name)
//   last_name     - Dynamic (confirmed last name, use "." if unknown)
//   email         - Dynamic (confirmed email address)

// ── Timezone conversion helper ────────────────────────────────────────────────
//
// Converts a naive local datetime string + IANA timezone to UTC milliseconds.
// Uses only Node.js built-ins (Intl.DateTimeFormat) - no external libraries.
//
// Strategy - "Intl offset trick":
//   1. Treat localDatetime as UTC to get a UTC anchor (utcGuess)
//   2. Format utcGuess in the target timezone to discover its local representation
//   3. Compute the delta between utcGuess and what it looks like locally
//   4. Apply that delta to recover the true UTC equivalent

function localTimeToUtcMs(localDatetime: string, timezone: string): number {
  const [datePart, timePart] = localDatetime.split('T');
  const [year, month, day] = (datePart ?? '').split('-').map(Number);
  const [hour, minute, second] = (timePart ?? '00:00:00').split(':').map(Number);

  // Step 1: treat the local time as UTC to form an anchor point
  const utcGuess = Date.UTC(year!, month! - 1, day!, hour!, minute!, second ?? 0);

  // Step 2: format utcGuess in the target timezone to see its local representation
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hour12: false,
  });

  const parts = fmt.formatToParts(new Date(utcGuess));
  const get = (type: string): number =>
    parseInt(parts.find(p => p.type === type)?.value ?? '0', 10);

  // Step 3: reconstruct the local time as a UTC value (hour12:false can emit 24 for midnight)
  const hourVal = get('hour') % 24;
  const localShown = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    hourVal,
    get('minute'),
    get('second'),
  );

  // Step 4: offset = utcGuess - localShown → true UTC = utcGuess + offset
  const offset = utcGuess - localShown;
  return utcGuess + offset;
}

// Returns false if the Intl API rejects the timezone string
function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ── Per-call failed-slots cache ───────────────────────────────────────────────
// Cal.com's /v2/slots endpoint has eventual consistency with /v2/bookings.
// When a booking fails with "host unavailable", we record the slot's UTC ms here
// so the alternatives list never re-offers the same stale slot within a call.
const failedSlotsCache = new Map<string, Set<number>>();

function recordFailedSlot(callId: string, utcMs: number): void {
  if (!failedSlotsCache.has(callId)) {
    failedSlotsCache.set(callId, new Set());
  }
  failedSlotsCache.get(callId)!.add(utcMs);
  // Evict oldest entry to prevent unbounded growth
  if (failedSlotsCache.size > 500) {
    const firstKey = failedSlotsCache.keys().next().value;
    if (firstKey !== undefined) failedSlotsCache.delete(firstKey);
  }
}

// slots must use slotsTimezone for their iso strings (pass CALENDAR_TIMEZONE when
// slots come directly from Cal.com before any convertSlotToTimezone call)
function filterOutFailedSlots(callId: string, slots: ParsedSlot[], slotsTimezone: string): ParsedSlot[] {
  const failedMs = failedSlotsCache.get(callId);
  if (!failedMs || failedMs.size === 0) return slots;
  const TOLERANCE_MS = 2 * 60 * 1000;
  return slots.filter(s => {
    try {
      const slotUtcMs = localTimeToUtcMs(s.iso, slotsTimezone);
      return !Array.from(failedMs).some(f => Math.abs(slotUtcMs - f) <= TOLERANCE_MS);
    } catch {
      return true;
    }
  });
}

export async function handleBookAppointment(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;
  const callId = String(body['call_id'] ?? '').trim();
  const selectedTime = String(body['selected_time'] ?? '').trim();
  const rawTimezone = String(body['timezone'] ?? '').trim();
  const firstName = String(body['first_name'] ?? '').trim();
  const rawLastName = String(body['last_name'] ?? '').trim();
  const email = String(body['email'] ?? '').trim().toLowerCase();

  // Mask email for logging: first 3 chars + @...
  const emailMasked = email.length > 3 ? `${email.slice(0, 3)}@...` : '***@...';

  logger.info('ultravox-tools:book:request', {
    callId,
    selectedTime,
    timezone: rawTimezone,
    firstName,
    email: emailMasked,
  });

  // ── Input validation ──────────────────────────────────────────────────────

  if (!callId || !selectedTime || !firstName || !email) {
    res.status(400).json({
      error: 'call_id, selected_time, first_name, and email are all required.',
    });
    return;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({
      error: `"${email}" does not look like a valid email address. Please confirm the correct email with the prospect.`,
    });
    return;
  }

  // selected_time must be a naive local datetime - no offset suffix allowed
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(selectedTime)) {
    res.status(400).json({
      error: `Invalid selected_time format: "${selectedTime}". Must be "YYYY-MM-DDTHH:MM:SS" with no timezone offset. Example: "2030-01-15T10:00:00".`,
    });
    return;
  }

  // Resolve timezone: fall back to the calendar zone if the AI omits it or sends an invalid value
  const timezone = rawTimezone && isValidTimezone(rawTimezone)
    ? rawTimezone
    : CALENDAR_TIMEZONE;

  const lastName = rawLastName || '.';

  // ── Timezone conversion ───────────────────────────────────────────────────

  let startTimeMs: number;
  try {
    startTimeMs = localTimeToUtcMs(selectedTime, timezone);
  } catch (tzErr) {
    res.status(400).json({
      error: `Could not convert "${selectedTime}" in timezone "${timezone}" to UTC: ${getErrorMessage(tzErr)}`,
    });
    return;
  }

  if (isNaN(startTimeMs)) {
    res.status(400).json({ error: `Invalid selected_time: "${selectedTime}" could not be parsed.` });
    return;
  }

  if (startTimeMs < Date.now() + 30 * 60 * 1000) {
    res.status(400).json({
      error: 'Selected time is in the past or too soon. Please choose a future time from the availability tool.',
    });
    return;
  }

  // ── Compute timezone label once (used in AI prompts + spoken responses) ──────
  const tzLabel = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'long' })
    .formatToParts(new Date())
    .find(p => p.type === 'timeZoneName')?.value ?? timezone;

  // ── Exact availability pre-check (±2 min) ─────────────────────────────────────
  // Verify the exact requested slot exists in Cal.com - no ±30 min tolerance.
  let alternativeSlots: ParsedSlot[] = [];
  try {
    const preCheckText = await fetchCalComAvailability(CAL_COM_EVENT_TYPE_ID);
    const preCheckSlots = parseAllSlots(preCheckText);
    const EXACT_SLOT_TOLERANCE_MS = 2 * 60 * 1000; // ±2 min to handle ISO parsing drift only

    const filteredPreCheck = filterOutFailedSlots(callId, preCheckSlots, CALENDAR_TIMEZONE);
    alternativeSlots = timezone !== CALENDAR_TIMEZONE
      ? filteredPreCheck.slice(0, 4).map(s => convertSlotToTimezone(s.iso, timezone))
      : filteredPreCheck.slice(0, 4);

    const slotAvailable = preCheckSlots.some(s => {
      const slotMs = localTimeToUtcMs(s.iso, CALENDAR_TIMEZONE);
      return Math.abs(slotMs - startTimeMs) <= EXACT_SLOT_TOLERANCE_MS;
    });

    if (!slotAvailable) {
      logger.warn('ultravox-tools:book:slot-not-available', {
        callId,
        requestedUtc: new Date(startTimeMs).toISOString(),
        requestedTimezone: timezone,
        availableSlotCount: alternativeSlots.length,
      });

      const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
      const filteredAltsNotAvail = filterOutFailedSlots(callId, alternativeSlots, timezone);
      const spokenResponse = await generateAlternativesResponse(filteredAltsNotAvail, requestedDisplay, tzLabel);
      res.json({
        response: spokenResponse,
        reason: 'slot_not_available',
        requested_time_utc: new Date(startTimeMs).toISOString(),
        requested_time_display: requestedDisplay,
        timezone_used: timezone,
        slots: filteredAltsNotAvail.map(s => ({ display: s.display, iso: s.iso })),
      });
      return;
    }

    // Cross-validate the exact slot against real-time bookings (catches Cal.com eventual consistency lag)
    try {
      const exactBookedTimes = await fetchExistingBookingTimes(
        startTimeMs - 60 * 60 * 1000,
        startTimeMs + 60 * 60 * 1000,
      );
      if (exactBookedTimes.size > 0) {
        const hasConflict = Array.from(exactBookedTimes).some(b => Math.abs(b - startTimeMs) < 60 * 60 * 1000);
        if (hasConflict) {
          logger.warn('ultravox-tools:book:slot-conflicts-with-existing-booking', {
            callId, requestedUtc: new Date(startTimeMs).toISOString(),
          });
          recordFailedSlot(callId, startTimeMs);
          const filteredAlts = filterOutFailedSlots(callId, alternativeSlots, timezone);
          const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
          const spokenResponse = await generateAlternativesResponse(filteredAlts, requestedDisplay, tzLabel);
          res.json({
            response: spokenResponse,
            reason: 'slot_not_available',
            requested_time_utc: new Date(startTimeMs).toISOString(),
            requested_time_display: requestedDisplay,
            timezone_used: timezone,
            slots: filteredAlts.map(s => ({ display: s.display, iso: s.iso })),
          });
          return;
        }
      }
    } catch { /* fail open - proceed to booking attempt */ }

    logger.info('ultravox-tools:book:slot-pre-check-passed', {
      callId,
      requestedUtc: new Date(startTimeMs).toISOString(),
    });
  } catch (preCheckErr) {
    logger.warn('ultravox-tools:book:pre-check-failed', {
      callId,
      error: getErrorMessage(preCheckErr),
    });
  }

  const calendarPreview = formatAppointmentTimeLocal(startTimeMs);

  logger.info('ultravox-tools:book:timezone-conversion', {
    inputTime: selectedTime,
    inputTimezone: timezone,
    utcMs: startTimeMs,
    calendarDisplay: calendarPreview,
  });

  try {
    // ── Lead lookup (early - needed for duplicate guard + gate) ─────────────────
    const lead = await resolveLeadForCall(callId, body);

    logger.info('ultravox-tools:book:lead-lookup', {
      callId,
      found: !!lead,
      leadId: lead?.id ?? null,
      hubspotVid: lead?.hubspot_contact_vid ?? null,
    });

    if (!lead) {
      logger.error('ultravox-tools:book:ALERT-lead-not-found', {
        callId,
        firstName,
        email: emailMasked,
        selectedTime,
        timezone,
        calendarPreview,
        action: 'MANUAL BOOKING REQUIRED - follow up after call ends',
      });
      res.json({
        response: "I'm so sorry, I wasn't able to complete the booking on my end just now. I'll make sure someone from our team reaches out right after this call to get your appointment confirmed. Thank you so much for your time — we'll be in touch very shortly!",
      });
      return;
    }

    // ── Pre-booking AI gate (receives DB stored name to detect transcription errors) ──
    if (callId && callId.length > 10) {
      const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
      const gateResult = await runPreBookingGate({
        callId, firstName, email,
        selectedTimeDisplay: requestedDisplay, timezone,
        leadStoredName: lead.contact_name ?? undefined,
      });

      if (!gateResult.proceed) {
        logger.warn('ultravox-tools:book:pre-booking-gate-failed', { callId });
        res.json({
          response: gateResult.spokenResponse ?? "Could you please confirm your name, email address, and the appointment time one more time before I go ahead and book that for you?",
          _debug: {
            gate: 'blocked',
            firstName_submitted: firstName,
            email_submitted: email,
            lead_stored_name: lead?.contact_name ?? null,
            selected_time_display: requestedDisplay,
            timezone,
          },
        });
        return;
      }

      logger.info('ultravox-tools:book:pre-booking-gate-passed', { callId });
    }

    const phoneNumber = lead.phone?.trim() || '';

    // Sync email to HubSpot before booking (no wait: this calendar has no CRM sync)
    if (lead.hubspot_contact_vid) {
      await syncEmailToHubSpotBeforeBooking(lead.hubspot_contact_vid, email, lead.id);
    }

    logger.info('ultravox-tools:book:cal-com-booking-attempt', {
      leadId: lead.id,
      eventTypeId: CAL_COM_EVENT_TYPE_ID,
      startIso: new Date(startTimeMs).toISOString(),
    });

    const bookingResult = await bookViaCalComDirect(CAL_COM_EVENT_TYPE_ID, {
      firstName,
      lastName,
      email,
      phoneNumber,
      startTimeMs,
      companyName: lead.company_name ?? undefined,
      leadId: lead.id,
      callId,
    });

    logger.info('ultravox-tools:book:cal-com-booking-result', {
      leadId: lead.id,
      success: bookingResult.success,
      uid: bookingResult.uid ?? null,
      confirmedSlot: bookingResult.startIso ?? new Date(startTimeMs).toISOString(),
      error: bookingResult.success ? undefined : bookingResult.error,
    });

    if (!bookingResult.success) {
      logger.warn('ultravox-tools:book:booking-failed-generating-response', {
        callId, leadId: lead.id, error: bookingResult.error,
      });

      // Record this slot as failed so it is never re-offered as an alternative
      recordFailedSlot(callId, startTimeMs);

      let freshAlternatives = alternativeSlots;
      try {
        const freshText = await fetchCalComAvailability(CAL_COM_EVENT_TYPE_ID);
        const freshSlots = parseAllSlots(freshText);
        // Filter out all known-failed slots before timezone conversion
        const filteredSlots = filterOutFailedSlots(callId, freshSlots, CALENDAR_TIMEZONE);
        freshAlternatives = timezone !== CALENDAR_TIMEZONE
          ? filteredSlots.slice(0, 4).map(s => convertSlotToTimezone(s.iso, timezone))
          : filteredSlots.slice(0, 4);
      } catch { /* use pre-check slots */ }

      const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
      const spokenResponse = await generateAlternativesResponse(freshAlternatives, requestedDisplay, tzLabel);
      res.json({
        response: spokenResponse,
        reason: 'cal_com_booking_failed',
        slots: freshAlternatives.map(s => ({ display: s.display, iso: s.iso })),
        _debug: {
          gate: 'passed',
          cal_com_error: bookingResult.error ?? 'unknown',
          start_iso_attempted: new Date(startTimeMs).toISOString(),
          event_type_id: CAL_COM_EVENT_TYPE_ID,
          firstName_submitted: firstName,
          email_submitted: email,
          timezone,
        },
      });
      return;
    }

    const confirmedMs = bookingResult.startIso
      ? new Date(bookingResult.startIso).getTime()
      : startTimeMs;
    const confirmedFormattedTime = formatAppointmentTimeLocal(confirmedMs);

    // Calendar local ISO for the hubspot_tz field: "YYYY-MM-DDTHH:MM:SS", no offset
    const calendarLocal = new Date(confirmedMs).toLocaleString('sv-SE', { timeZone: CALENDAR_TIMEZONE });
    const calendarIsoLocal = calendarLocal.replace(' ', 'T');

    logger.info('ultravox-tools:book:db-update', {
      leadId: lead.id,
      appointmentBookedFor: confirmedFormattedTime,
      outreachStatus: 'paused_appointment_booked',
    });

    await supabase.from('leads').update({
      appointment_booked_for: confirmedFormattedTime,
      appointment_booked_for_hubspot_tz: calendarIsoLocal,
      hubspot_meeting_link: bookingResult.meetingLink ?? '',
      hubspot_meeting_calendar_event_id: bookingResult.uid ?? '',
      hubspot_meeting_id: '',
      cal_com_booking_uid: bookingResult.uid ?? '',
      appointment_booked_email_to_send_invites_to: email,
      contact_name: `${firstName} ${lastName}`.trim(),
      appointment_noshow_followup_sequence_active: false,
      outreach_status: 'paused_appointment_booked',
    }).eq('id', lead.id);

    // HubSpot contact update (fire-and-forget)
    if (lead.hubspot_contact_vid) {
      void updateHubSpotContactAfterBooking({
        hubspotVid: lead.hubspot_contact_vid,
        startTimeMs: confirmedMs,
        meetingLink: bookingResult.meetingLink ?? '',
        email,
        leadId: lead.id,
      });
    }

    // Attendance management trigger
    void triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: new Date(confirmedMs).toISOString(),
      appointmentAtLocal: calendarIsoLocal,
      phoneNumber: phoneNumber,
      firstName,
      lastName,
      hubspotMeetingId: '',
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    }).catch(err =>
      logger.warn('ultravox-tools:book:attendance-management-failed', { leadId: lead.id, error: getErrorMessage(err) }),
    );

    void stopAllSequencesForAppointment({ leadId: lead.id, email }).catch(err =>
      logger.warn('ultravox-tools: stopAllSequencesForAppointment failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      }),
    );

    // Timezone note: included when the prospect is not in the calendar zone
    const timezoneNote = timezone !== CALENDAR_TIMEZONE
      ? `Note: Prospect's timezone is ${timezone}. Appointment stored as ${confirmedFormattedTime}.`
      : '';

    logger.info('ultravox-tools:book:success', {
      callId,
      leadId: lead.id,
      confirmedFormattedTime,
      uid: bookingResult.uid,
    });

    void enrollBookedLeadInOnePagerCampaign({
      id: lead.id,
      email: email,
      contact_name: (`${firstName} ${lastName}`.trim() || lead.contact_name) ?? null,
      company_name: lead.company_name ?? null,
    });

    const appointmentTimeProspectTz = toTtsTimeString(new Date(confirmedMs), timezone);

    res.json({
      success: true,
      confirmation: `Your appointment is confirmed for ${confirmedFormattedTime}. A confirmation email will be sent to ${email}.`,
      appointment_time_business_tz: confirmedFormattedTime,
      appointment_time_prospect_tz: `${appointmentTimeProspectTz} ${tzLabel}`,
      timezone_note: timezoneNote,
      meeting_link: bookingResult.meetingLink ?? '',
      uid: bookingResult.uid ?? '',
      attendee_name: `${firstName} ${lastName}`.trim(),
      attendee_email: email,
      google_meet_note: MEETING_JOIN_NOTE,
    });
  } catch (err) {
    logger.error('ultravox-tools:book:error', { callId, error: getErrorMessage(err) });
    res.status(500).json({
      error: `Booking encountered an error: ${getErrorMessage(err)}. Please try again or choose a different time.`,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tool 3 - POST /webhooks/tools/cancel-appointment
// ─────────────────────────────────────────────────────────────────────────────
//
// Ultravox parameters:
//   call_id - Automatic
//
// Cancels the most recently booked appointment for this lead, removes it from
// Cal.com, clears all appointment fields in DB and HubSpot.

// ─────────────────────────────────────────────────────────────────────────────
// Shared lead-lookup helper for cancel + reschedule
// Same fallback chain as book_appointment: call_id → callMetadata.email → test
// ─────────────────────────────────────────────────────────────────────────────

async function resolveLeadForCall(
  callId: string,
  body: Record<string, unknown>,
): Promise<LeadRecord | null> {
  let lead = await findLeadByCallId(callId);
  if (!lead) {
    let metadataEmail: string | null = null;
    const rawCallMetadata = body['callMetadata'];
    if (rawCallMetadata) {
      try {
        const parsed = typeof rawCallMetadata === 'string'
          ? JSON.parse(rawCallMetadata) as Record<string, unknown>
          : rawCallMetadata as Record<string, unknown>;
        if (typeof parsed['email'] === 'string' && parsed['email'].trim().length > 0) {
          metadataEmail = parsed['email'].toLowerCase().trim();
        }
      } catch { /* skip */ }
    }
    if (!metadataEmail) {
      logger.error('resolveLeadForCall: no callMetadata email - cannot resolve lead', { callId });
      return null;
    }
    lead = await findLeadByEmail(metadataEmail);
  }
  return lead;
}

export async function handleCancelAppointment(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;
  const callId = String(body['call_id'] ?? '').trim();

  logger.info('ultravox-tools:cancel:request', { callId });

  if (!callId) {
    res.status(400).json({ error: 'call_id is required' });
    return;
  }

  try {
    const lead = await resolveLeadForCall(callId, body);

    logger.info('ultravox-tools:cancel:lead-lookup', {
      callId,
      found: !!lead,
      leadId: lead?.id ?? null,
      hasExistingAppointment: !!lead?.appointment_booked_for,
      appointmentBookedFor: lead?.appointment_booked_for ?? null,
    });

    if (!lead) {
      logger.error('ultravox-tools:cancel:ALERT-lead-not-found', {
        callId,
        action: 'MANUAL CANCEL REQUIRED',
      });
      res.json({
        response: "I'm sorry, I wasn't able to find your appointment on my end. I'll make sure someone from our team reaches out to handle this right after the call. Thank you for your patience!",
      });
      return;
    }

    if (!lead.appointment_booked_for) {
      logger.info('ultravox-tools:cancel:no-appointment', { leadId: lead.id });
      res.json({
        success: true,
        message: 'No meeting is booked for this lead, so there is nothing to cancel.',
      });
      return;
    }

    const calApiKey = process.env.CAL_COM_API_KEY;
    if (!calApiKey) throw new Error('Missing CAL_COM_API_KEY');

    let calCancelled = false;
    const bookingUid = lead.cal_com_booking_uid;

    if (bookingUid) {
      logger.info('ultravox-tools:cancel:cal-com-cancel-attempt', {
        leadId: lead.id,
        bookingUid,
        method: 'uid',
      });

      try {
        await axios.post(
          `${CAL_COM_API_BASE}/bookings/${bookingUid}/cancel`,
          { cancellationReason: 'Rescheduling requested during call' },
          {
            headers: {
              'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
              Authorization: `Bearer ${calApiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
            validateStatus: () => true,
          },
        );
        calCancelled = true;
        logger.info('ultravox-tools:cancel:cal-com-cancel-result', {
          leadId: lead.id,
          cancelled: true,
        });
      } catch (err) {
        logger.warn('ultravox-tools:cancel:cal-com-cancel-result', {
          leadId: lead.id,
          cancelled: false,
          error: getErrorMessage(err),
        });
      }
    } else {
      // No UID stored - attempt lookup by attendee email
      logger.warn('ultravox-tools:cancel:cal-com-cancel-attempt', {
        leadId: lead.id,
        bookingUid: null,
        method: lead.email ? 'email-lookup' : 'none',
      });

      if (lead.email) {
        try {
          const listResp = await axios.get(`${CAL_COM_API_BASE}/bookings`, {
            params: { attendeeEmail: lead.email, take: 5 },
            headers: {
              'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
              Authorization: `Bearer ${calApiKey}`,
            },
            timeout: 10000,
          });
          const bookings = ((listResp.data as { data?: Array<{ uid?: string; status?: string }> })?.data ?? [])
            .filter(b => b.status === 'upcoming' || b.status === 'accepted');

          if (bookings.length > 0 && bookings[0]?.uid) {
            const uid = bookings[0].uid;
            await axios.post(
              `${CAL_COM_API_BASE}/bookings/${uid}/cancel`,
              { cancellationReason: 'Rescheduling requested during call' },
              {
                headers: {
                  'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
                  Authorization: `Bearer ${calApiKey}`,
                  'Content-Type': 'application/json',
                },
                timeout: 15000,
                validateStatus: () => true,
              },
            );
            calCancelled = true;
            logger.info('ultravox-tools:cancel:cal-com-cancel-result', {
              leadId: lead.id,
              cancelled: true,
            });
          } else {
            logger.warn('ultravox-tools:cancel:cal-com-cancel-result', {
              leadId: lead.id,
              cancelled: false,
              error: 'No upcoming/accepted bookings found for this email',
            });
          }
        } catch (err) {
          logger.warn('ultravox-tools:cancel:cal-com-cancel-result', {
            leadId: lead.id,
            cancelled: false,
            error: getErrorMessage(err),
          });
        }
      }
    }

    // Clear all appointment fields in DB regardless of Cal.com outcome
    const fieldsCleared = [
      'appointment_booked_for',
      'appointment_booked_for_hubspot_tz',
      'hubspot_meeting_link',
      'hubspot_meeting_id',
      'cal_com_booking_uid',
      'hubspot_meeting_calendar_event_id',
      'appointment_booked_email_to_send_invites_to',
      'appointment_noshow_followup_sequence_active',
      'outreach_status',
    ];

    await supabase.from('leads').update({
      appointment_booked_for: null,
      appointment_booked_for_hubspot_tz: null,
      hubspot_meeting_link: null,
      hubspot_meeting_id: null,
      cal_com_booking_uid: null,
      hubspot_meeting_calendar_event_id: null,
      appointment_booked_email_to_send_invites_to: null,
      appointment_noshow_followup_sequence_active: false,
      outreach_status: 'active',
    }).eq('id', lead.id);

    logger.info('ultravox-tools:cancel:db-cleared', {
      leadId: lead.id,
      fieldsCleared,
    });

    // Update HubSpot contact status to reflect cancellation
    if (lead.hubspot_contact_vid) {
      const token = process.env.HUBSPOT_ACCESS_TOKEN;
      if (token) {
        void axios.patch(
          `https://api.hubapi.com/crm/v3/objects/contacts/${lead.hubspot_contact_vid}`,
          { properties: { outbound_contact_status: 'Appointment Cancelled' } },
          { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 10000 },
        ).catch(err =>
          logger.warn('ultravox-tools:cancel:hubspot-update-failed', { leadId: lead.id, error: getErrorMessage(err) }),
        );
      }
    }

    logger.info('ultravox-tools:cancel:success', {
      callId,
      leadId: lead.id,
      calCancelled,
    });

    res.json({
      success: true,
      message: `The appointment has been cancelled. The lead is now available for rescheduling.`,
      cancelled_appointment_time: lead.appointment_booked_for,
      cal_com_cancelled: calCancelled,
      next_action: 'Call check_availability immediately and offer the prospect new times to reschedule.',
    });
  } catch (err) {
    logger.error('ultravox-tools:cancel:error', { callId, error: getErrorMessage(err) });
    res.status(500).json({ error: `Cancellation encountered an error: ${getErrorMessage(err)}` });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Tool 4 - POST /webhooks/tools/reschedule-appointment
// ─────────────────────────────────────────────────────────────────────────────
//
// Ultravox parameters:
//   call_id       - Automatic (Ultravox system provides this)
//   callMetadata  - Automatic (Call Metadata - contains dispatch-time email for fallback)
//   selected_time - Dynamic - new time as LOCAL clock "YYYY-MM-DDTHH:MM:SS", no offset
//   timezone      - Dynamic - IANA timezone the prospect is in (default BUSINESS_TIMEZONE)
//   first_name    - Dynamic (confirmed first name)
//   last_name     - Dynamic (confirmed last name, use "." if unknown)
//   email         - Dynamic (confirmed email address)
//
// Flow: cancel old Cal.com booking (best-effort) → book new slot → update DB + HubSpot

export async function handleRescheduleAppointment(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;
  const callId = String(body['call_id'] ?? '').trim();
  const selectedTime = String(body['selected_time'] ?? '').trim();
  const rawTimezone = String(body['timezone'] ?? '').trim();
  const firstName = String(body['first_name'] ?? '').trim();
  const rawLastName = String(body['last_name'] ?? '').trim();
  const email = String(body['email'] ?? '').trim().toLowerCase();

  const emailMasked = email.length > 3 ? `${email.slice(0, 3)}@...` : '***@...';

  logger.info('ultravox-tools:reschedule:request', {
    callId, selectedTime, timezone: rawTimezone, firstName, email: emailMasked,
  });

  // ── Validation ────────────────────────────────────────────────────────────

  if (!callId || !selectedTime || !firstName || !email) {
    res.status(400).json({ error: 'call_id, selected_time, first_name, and email are all required.' });
    return;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: `"${email}" does not look like a valid email address.` });
    return;
  }

  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(selectedTime)) {
    res.status(400).json({
      error: `Invalid selected_time format: "${selectedTime}". Must be "YYYY-MM-DDTHH:MM:SS" with no timezone offset.`,
    });
    return;
  }

  const timezone = rawTimezone && isValidTimezone(rawTimezone) ? rawTimezone : CALENDAR_TIMEZONE;
  const lastName = rawLastName || '.';

  let startTimeMs: number;
  try {
    startTimeMs = localTimeToUtcMs(selectedTime, timezone);
  } catch (tzErr) {
    res.status(400).json({
      error: `Could not convert "${selectedTime}" in timezone "${timezone}" to UTC: ${getErrorMessage(tzErr)}`,
    });
    return;
  }

  if (isNaN(startTimeMs)) {
    res.status(400).json({ error: `Invalid selected_time: "${selectedTime}" could not be parsed.` });
    return;
  }

  if (startTimeMs < Date.now() + 30 * 60 * 1000) {
    res.status(400).json({ error: 'Selected time is in the past or too soon. Please choose a future time.' });
    return;
  }

  // ── Compute timezone label once ───────────────────────────────────────────────
  const tzLabel = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'long' })
    .formatToParts(new Date())
    .find(p => p.type === 'timeZoneName')?.value ?? timezone;

  // ── Exact availability pre-check (±2 min) ─────────────────────────────────────
  let alternativeSlots: ParsedSlot[] = [];
  try {
    const preCheckText = await fetchCalComAvailability(CAL_COM_EVENT_TYPE_ID);
    const preCheckSlots = parseAllSlots(preCheckText);
    const EXACT_SLOT_TOLERANCE_MS = 2 * 60 * 1000;

    const filteredPreCheck = filterOutFailedSlots(callId, preCheckSlots, CALENDAR_TIMEZONE);
    alternativeSlots = timezone !== CALENDAR_TIMEZONE
      ? filteredPreCheck.slice(0, 4).map(s => convertSlotToTimezone(s.iso, timezone))
      : filteredPreCheck.slice(0, 4);

    const slotAvailable = preCheckSlots.some(s => {
      const slotMs = localTimeToUtcMs(s.iso, CALENDAR_TIMEZONE);
      return Math.abs(slotMs - startTimeMs) <= EXACT_SLOT_TOLERANCE_MS;
    });

    if (!slotAvailable) {
      logger.warn('ultravox-tools:reschedule:slot-not-available', {
        callId,
        requestedUtc: new Date(startTimeMs).toISOString(),
        requestedTimezone: timezone,
        availableSlotCount: alternativeSlots.length,
      });

      const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
      const filteredAltsNotAvail = filterOutFailedSlots(callId, alternativeSlots, timezone);
      const spokenResponse = await generateAlternativesResponse(filteredAltsNotAvail, requestedDisplay, tzLabel);
      res.json({
        response: spokenResponse,
        reason: 'slot_not_available',
        requested_time_utc: new Date(startTimeMs).toISOString(),
        requested_time_display: requestedDisplay,
        timezone_used: timezone,
        slots: filteredAltsNotAvail.map(s => ({ display: s.display, iso: s.iso })),
      });
      return;
    }

    // Cross-validate the exact slot against real-time bookings (catches Cal.com eventual consistency lag)
    try {
      const exactBookedTimes = await fetchExistingBookingTimes(
        startTimeMs - 60 * 60 * 1000,
        startTimeMs + 60 * 60 * 1000,
      );
      if (exactBookedTimes.size > 0) {
        const hasConflict = Array.from(exactBookedTimes).some(b => Math.abs(b - startTimeMs) < 60 * 60 * 1000);
        if (hasConflict) {
          logger.warn('ultravox-tools:reschedule:slot-conflicts-with-existing-booking', {
            callId, requestedUtc: new Date(startTimeMs).toISOString(),
          });
          recordFailedSlot(callId, startTimeMs);
          const filteredAlts = filterOutFailedSlots(callId, alternativeSlots, timezone);
          const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
          const spokenResponse = await generateAlternativesResponse(filteredAlts, requestedDisplay, tzLabel);
          res.json({
            response: spokenResponse,
            reason: 'slot_not_available',
            requested_time_utc: new Date(startTimeMs).toISOString(),
            requested_time_display: requestedDisplay,
            timezone_used: timezone,
            slots: filteredAlts.map(s => ({ display: s.display, iso: s.iso })),
          });
          return;
        }
      }
    } catch { /* fail open - proceed to booking attempt */ }

    logger.info('ultravox-tools:reschedule:slot-pre-check-passed', {
      callId,
      requestedUtc: new Date(startTimeMs).toISOString(),
    });
  } catch (preCheckErr) {
    logger.warn('ultravox-tools:reschedule:pre-check-failed', {
      callId,
      error: getErrorMessage(preCheckErr),
    });
  }

  const calendarPreview = formatAppointmentTimeLocal(startTimeMs);

  try {
    // ── Lead lookup ───────────────────────────────────────────────────────────
    const lead = await resolveLeadForCall(callId, body);

    logger.info('ultravox-tools:reschedule:lead-lookup', {
      callId, found: !!lead, leadId: lead?.id ?? null, hubspotVid: lead?.hubspot_contact_vid ?? null,
    });

    if (!lead) {
      logger.error('ultravox-tools:reschedule:ALERT-lead-not-found', {
        callId, firstName, email: emailMasked, selectedTime, timezone, calendarPreview,
        action: 'MANUAL RESCHEDULE REQUIRED - follow up after call ends',
      });
      res.json({
        response: "I'm so sorry, I wasn't able to update your appointment on my end right now. I'll make sure someone from our team reaches out right after this call to get everything rescheduled for you. Thank you so much for your patience!",
      });
      return;
    }

    const previousAppointment = lead.appointment_booked_for ?? 'unknown';

    // ── Cancel old Cal.com booking (best-effort - don't abort on failure) ─────
    const calApiKey = process.env.CAL_COM_API_KEY;
    if (calApiKey && lead.cal_com_booking_uid) {
      try {
        await axios.post(
          `${CAL_COM_API_BASE}/bookings/${lead.cal_com_booking_uid}/cancel`,
          { cancellationReason: 'Rescheduled by prospect during call' },
          {
            headers: {
              'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
              Authorization: `Bearer ${calApiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
            validateStatus: () => true,
          },
        );
        logger.info('ultravox-tools:reschedule:old-booking-cancelled', {
          leadId: lead.id, oldUid: lead.cal_com_booking_uid,
        });
      } catch (err) {
        logger.warn('ultravox-tools:reschedule:old-cancel-failed', {
          leadId: lead.id, error: getErrorMessage(err),
        });
      }
    }

    // Sync email to HubSpot before booking (no wait: this calendar has no CRM sync)
    if (lead.hubspot_contact_vid) {
      await syncEmailToHubSpotBeforeBooking(lead.hubspot_contact_vid, email, lead.id);
    }

    logger.info('ultravox-tools:reschedule:cal-com-booking-attempt', {
      leadId: lead.id, eventTypeId: CAL_COM_EVENT_TYPE_ID, startIso: new Date(startTimeMs).toISOString(),
    });

    // ── Book new slot ─────────────────────────────────────────────────────────
    const phoneNumber = lead.phone?.trim() || '';
    const bookingResult = await bookViaCalComDirect(CAL_COM_EVENT_TYPE_ID, {
      firstName,
      lastName,
      email,
      phoneNumber,
      startTimeMs,
      companyName: lead.company_name ?? undefined,
      leadId: lead.id,
      callId,
    });

    logger.info('ultravox-tools:reschedule:cal-com-booking-result', {
      leadId: lead.id,
      success: bookingResult.success,
      uid: bookingResult.uid ?? null,
      error: bookingResult.success ? undefined : bookingResult.error,
    });

    if (!bookingResult.success) {
      logger.warn('ultravox-tools:reschedule:booking-failed-generating-response', {
        callId, leadId: lead.id, error: bookingResult.error,
      });

      // Record this slot as failed so it is never re-offered as an alternative
      recordFailedSlot(callId, startTimeMs);

      let freshAlternatives = alternativeSlots;
      try {
        const freshText = await fetchCalComAvailability(CAL_COM_EVENT_TYPE_ID);
        const freshSlots = parseAllSlots(freshText);
        // Filter out all known-failed slots before timezone conversion
        const filteredSlots = filterOutFailedSlots(callId, freshSlots, CALENDAR_TIMEZONE);
        freshAlternatives = timezone !== CALENDAR_TIMEZONE
          ? filteredSlots.slice(0, 4).map(s => convertSlotToTimezone(s.iso, timezone))
          : filteredSlots.slice(0, 4);
      } catch { /* use pre-check slots */ }

      const requestedDisplay = toTtsTimeString(new Date(startTimeMs), timezone);
      const spokenResponse = await generateAlternativesResponse(freshAlternatives, requestedDisplay, tzLabel);
      res.json({
        response: spokenResponse,
        reason: 'cal_com_booking_failed',
        slots: freshAlternatives.map(s => ({ display: s.display, iso: s.iso })),
        _debug: {
          cal_com_error: bookingResult.error ?? 'unknown',
          start_iso_attempted: new Date(startTimeMs).toISOString(),
          event_type_id: CAL_COM_EVENT_TYPE_ID,
          firstName_submitted: firstName,
          email_submitted: email,
          timezone,
        },
      });
      return;
    }

    // ── DB update ─────────────────────────────────────────────────────────────
    const confirmedMs = bookingResult.startIso ? new Date(bookingResult.startIso).getTime() : startTimeMs;
    const confirmedFormattedTime = formatAppointmentTimeLocal(confirmedMs);
    const calendarLocal = new Date(confirmedMs).toLocaleString('sv-SE', { timeZone: CALENDAR_TIMEZONE });
    const calendarIsoLocal = calendarLocal.replace(' ', 'T');

    logger.info('ultravox-tools:reschedule:db-update', {
      leadId: lead.id, previousAppointment, newAppointment: confirmedFormattedTime,
    });

    await supabase.from('leads').update({
      appointment_booked_for: confirmedFormattedTime,
      appointment_booked_for_hubspot_tz: calendarIsoLocal,
      hubspot_meeting_link: bookingResult.meetingLink ?? '',
      hubspot_meeting_calendar_event_id: bookingResult.uid ?? '',
      hubspot_meeting_id: '',
      cal_com_booking_uid: bookingResult.uid ?? '',
      appointment_booked_email_to_send_invites_to: email,
      contact_name: `${firstName} ${lastName}`.trim(),
      appointment_noshow_followup_sequence_active: false,
      outreach_status: 'paused_appointment_booked',
    }).eq('id', lead.id);

    // HubSpot contact update (fire-and-forget)
    if (lead.hubspot_contact_vid) {
      void updateHubSpotContactAfterBooking({
        hubspotVid: lead.hubspot_contact_vid,
        startTimeMs: confirmedMs,
        meetingLink: bookingResult.meetingLink ?? '',
        email,
        leadId: lead.id,
      });
    }

    // Attendance management trigger
    void triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: new Date(confirmedMs).toISOString(),
      appointmentAtLocal: calendarIsoLocal,
      phoneNumber: phoneNumber,
      firstName,
      lastName,
      hubspotMeetingId: '',
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    }).catch(err =>
      logger.warn('ultravox-tools:reschedule:attendance-management-failed', { leadId: lead.id, error: getErrorMessage(err) }),
    );

    logger.info('ultravox-tools:reschedule:success', {
      callId, leadId: lead.id, previousAppointment, confirmedFormattedTime, uid: bookingResult.uid,
    });

    void enrollBookedLeadInOnePagerCampaign({
      id: lead.id,
      email: email,
      contact_name: (`${firstName} ${lastName}`.trim() || lead.contact_name) ?? null,
      company_name: lead.company_name ?? null,
    });

    const rescheduleTimezoneNote = timezone !== CALENDAR_TIMEZONE
      ? `Note: Prospect's timezone is ${timezone}. Appointment stored as ${confirmedFormattedTime} (${BUSINESS_TIMEZONE}).`
      : '';
    const newTimeProspectTz = toTtsTimeString(new Date(confirmedMs), timezone);

    res.json({
      success: true,
      confirmation: `Your appointment has been rescheduled to ${confirmedFormattedTime}. A confirmation email will be sent to ${email}.`,
      previous_appointment_time: previousAppointment,
      new_appointment_time_business_tz: confirmedFormattedTime,
      new_appointment_time_prospect_tz: `${newTimeProspectTz} ${tzLabel}`,
      timezone_note: rescheduleTimezoneNote,
      meeting_link: bookingResult.meetingLink ?? '',
      uid: bookingResult.uid ?? '',
      attendee_name: `${firstName} ${lastName}`.trim(),
      attendee_email: email,
      google_meet_note: MEETING_JOIN_NOTE,
    });
  } catch (err) {
    logger.error('ultravox-tools:reschedule:error', { callId, error: getErrorMessage(err) });
    res.status(500).json({
      error: `Rescheduling encountered an error: ${getErrorMessage(err)}. Please try again or choose a different time.`,
    });
  }
}
