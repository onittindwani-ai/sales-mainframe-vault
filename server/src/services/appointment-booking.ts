import axios from 'axios';
import { getAiReply } from './ai';
import { logger } from '../utils/logger';
import { BUSINESS_NAME, BUSINESS_TIMEZONE, utcOffsetString, zonedTimeToUtcMs } from './business-config';
import { AI_DISCLOSURE } from '../config/business';

export interface AppointmentDetails {
  email: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
  startTimeMs: number; // UTC milliseconds
  timezone: string;
  companyName?: string;
  website?: string;
}

export interface BookingResult {
  success: boolean;
  meetingLink?: string;
  calendarEventId?: string;
  error?: string;
}

export interface AppointmentTimeResult {
  formattedTime: string;   // "14th January 2030 at 3:00 PM"
  standardTime: string;    // UTC ISO string
  utcTimestampMs: number;
  localIsoTime: string;  // "2030-01-14T15:00:00" business-local time (no UTC offset) for attendance mgmt
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Adds ordinal suffix to a day number (1 → "1st", 2 → "2nd", etc.)
 */
function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

/**
 * Parse "DD/MM/YYYY HH:MM" (business time zone) → AppointmentTimeResult
 */
export function parseAppointmentTime(datetimeStr: string): AppointmentTimeResult {
  const match = datetimeStr.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Invalid datetime format: ${datetimeStr}`);
  const [, day, month, year, hour, minute] = match;

  // Convert business-local time → UTC ms
  const utcTimestampMs = localDatetimeToUtcMs(datetimeStr);

  // standardTime: UTC ISO string
  const standardTime = new Date(utcTimestampMs).toISOString();

  // formattedTime: "14th January 2030 at 3:00 PM"
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const dayNum = parseInt(day, 10);
  const monthNum = parseInt(month, 10);
  const hourNum = parseInt(hour, 10);
  const minuteNum = parseInt(minute, 10);
  const monthName = monthNames[monthNum - 1] ?? '';
  const period = hourNum >= 12 ? 'PM' : 'AM';
  const displayHour = hourNum > 12 ? hourNum - 12 : hourNum === 0 ? 12 : hourNum;
  const displayMinute = minuteNum === 0 ? '00' : String(minuteNum).padStart(2, '0');
  const formattedTime = `${ordinal(dayNum)} ${monthName} ${year} at ${displayHour}:${displayMinute} ${period}`;

  // Business-local ISO string - no UTC offset, for attendance management system
  const localIsoTime = `${year}-${month}-${day}T${hour}:${minute}:00`;

  return { formattedTime, standardTime, utcTimestampMs, localIsoTime };
}

function buildWeekCalendar(): string {
  const now = new Date();
  const lines: string[] = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(now.getTime() + i * 86400000);
    const dateStr = d.toLocaleDateString('en-GB', { timeZone: BUSINESS_TIMEZONE });
    const weekday = d.toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'long' });
    const [dd, mm, yyyy] = dateStr.split('/');
    const suffix = i === 0 ? '  ← TODAY' : i === 1 ? '  ← TOMORROW' : '';
    lines.push(`  ${weekday}: ${dd}/${mm}/${yyyy}${suffix}`);
  }
  return lines.join('\n');
}

/**
 * Extract appointment date/time from conversation transcript.
 * Returns "DD/MM/YYYY HH:MM" in the business time zone or "NO_APPOINTMENT_FOUND"
 */
export async function extractAppointmentDatetime(
  conversationText: string,
): Promise<string> {
  const parts = new Date().toLocaleDateString('en-GB', { timeZone: BUSINESS_TIMEZONE }).split('/');
  const timePart = new Date().toLocaleTimeString('en-US', { timeZone: BUSINESS_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  const refDateNumeric = `${parts[0]}/${parts[1]}/${parts[2]} ${timePart}`;
  const refDateReadable = new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const weekCalendar = buildWeekCalendar();

  const prompt = `You are a precise datetime extraction engine analyzing a sales call transcript.

═══════════════════════════════════════════════════════════════
  TEMPORAL ANCHOR — READ THIS BEFORE ANYTHING ELSE
═══════════════════════════════════════════════════════════════

The call happened TODAY. Today's exact date and time (${BUSINESS_TIMEZONE}):

  ${refDateReadable}
  Numeric: ${refDateNumeric}  (DD/MM/YYYY HH:MM, 24-hour)

THE NEXT 14 DAYS — use this table to resolve day names like "Thursday", "Monday", etc.:

${weekCalendar}

══ CRITICAL DAY-NAME RULE ══════════════════════════════════════
  When someone says "[weekday]" or "this [weekday]":
    → Look it up in the table above.
    → Use the FIRST occurrence that is TODAY or in the future.
    → NEVER jump to the following week unless they explicitly say "NEXT [weekday]".
    → "tomorrow" → TODAY + 1 day (see TOMORROW row above).
    → "next week" or "next [weekday]" → find that day in the second week above.

  Example: if today is Wednesday 24/04/2030:
    "Thursday"        → 25/04/2030  (next day — NOT the following Thursday)
    "this Thursday"   → 25/04/2030  (same rule)
    "next Thursday"   → 02/05/2030  (explicitly next week)
    "tomorrow"        → 25/04/2030
    "Monday"          → 29/04/2030  (next Monday, since Wednesday is after Monday)
════════════════════════════════════════════════════════════════

═══════════════════════════════════════════════════════════════
  CALL TRANSCRIPT
═══════════════════════════════════════════════════════════════

${conversationText}

═══════════════════════════════════════════════════════════════
  YOUR TASK
═══════════════════════════════════════════════════════════════

1. Find the EXACT appointment date and time agreed upon in the transcript.
2. Output the time in ${BUSINESS_TIMEZONE} time.
3. If the transcript mentions a timezone other than ${BUSINESS_TIMEZONE}, convert it:

   TIMEZONE CONVERSION TO ${BUSINESS_TIMEZONE} (account for DST differences):
   ─ {TIMEZONE_B}: ADD {OFFSET_B}h
   ─ {TIMEZONE_C}: ADD {OFFSET_C}h
   ─ {TIMEZONE_D}: ADD {OFFSET_D}h
   ─ {TIMEZONE_E}: ADD {OFFSET_E}h
   ─ {TIMEZONE_F}: ADD {OFFSET_F}h (no DST)

   Example: "11:30 AM {TIMEZONE_B}" → 11:30 + {OFFSET_B}h in ${BUSINESS_TIMEZONE} → output the converted time
   Example: "9 AM {TIMEZONE_E}" → 9:00 + {OFFSET_E}h in ${BUSINESS_TIMEZONE} → output the converted time

4. If no timezone is mentioned → assume ${BUSINESS_TIMEZONE} time, output as-is.

═══════════════════════════════════════════════════════════════
  OUTPUT FORMAT (STRICT)
═══════════════════════════════════════════════════════════════

Exactly one line: DD/MM/YYYY HH:MM  (24-hour ${BUSINESS_TIMEZONE} time, leading zeros required)

Do NOT include: weekday name, month name, timezone, AM/PM, explanation, or any extra text.

Valid examples:
  25/04/2030 10:30
  29/04/2030 17:00
  05/05/2030 09:30

If no appointment is found, output exactly: NO_APPOINTMENT_FOUND`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const cleaned = reply.trim();
    if (cleaned === 'NO_APPOINTMENT_FOUND') return 'NO_APPOINTMENT_FOUND';
    // Validate strict DD/MM/YYYY HH:MM format
    if (/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/.test(cleaned)) return cleaned;
    logger.warn('extractAppointmentDatetime: AI returned unexpected format', { raw: cleaned });
    return 'NO_APPOINTMENT_FOUND';
  } catch (err) {
    logger.error('extractAppointmentDatetime failed', { error: getErrorMessage(err) });
    return 'NO_APPOINTMENT_FOUND';
  }
}

/**
 * Extract contact name and email from conversation.
 */
export async function extractContactInfo(
  conversationText: string,
  fallbackName?: string,
  fallbackEmail?: string,
): Promise<{ firstName: string; lastName: string; email: string }> {
  const prompt = `Extract the contact's full name and email from this conversation.
Return ONLY valid JSON: {"first_name": "...", "last_name": "...", "email": "..."}
Use empty string if not found. Do not include any other text.

Conversation:
${conversationText}`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    // Strip markdown code fences if AI wraps JSON in ```json...``` blocks
    const stripped = reply.trim().replace(/^```(?:json)?\s*/im, '').replace(/\s*```\s*$/im, '').trim();
    const parsed = JSON.parse(stripped) as { first_name?: string; last_name?: string; email?: string };
    const firstName = parsed.first_name?.trim() || (fallbackName ? fallbackName.split(' ')[0] : '') || '';
    const lastNameParts = fallbackName ? fallbackName.trim().split(/\s+/).slice(1).join(' ') : '';
    const lastName = parsed.last_name?.trim() || lastNameParts || '';
    const email = parsed.email?.trim() || fallbackEmail || '';
    return { firstName, lastName, email };
  } catch (err) {
    logger.error('extractContactInfo failed', { error: getErrorMessage(err) });
    const nameParts = (fallbackName ?? '').trim().split(/\s+/);
    return {
      firstName: nameParts[0] ?? '',
      lastName: nameParts.slice(1).join(' '),
      email: fallbackEmail ?? '',
    };
  }
}

/**
 * Convert "DD/MM/YYYY HH:MM" business-time-zone string to UTC milliseconds timestamp.
 */
export function localDatetimeToUtcMs(datetimeStr: string): number {
  // Parse DD/MM/YYYY HH:MM
  const match = datetimeStr.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Invalid datetime format: ${datetimeStr}`);
  const [, day, month, year, hour, minute] = match;
  return zonedTimeToUtcMs(Number(year), Number(month), Number(day), Number(hour), Number(minute));
}

/**
 * Get HubSpot meeting ID for a contact after booking.
 * Returns the most recently created meeting (highest numeric ID).
 * Retries up to 3 times with 2-second delays - HubSpot may take a moment
 * to index the association after the booking API call completes.
 */
export async function getHubSpotMeetingId(hubspotVid: string): Promise<string> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) {
    logger.warn('getHubSpotMeetingId: missing HUBSPOT_ACCESS_TOKEN');
    return '';
  }

  // HubSpot can take 10-30s to index a new meeting association after booking.
  // Use 5 retries with progressive delays: 2s, 5s, 8s, 12s, 15s = ~42s max.
  const MAX_RETRIES = 5;
  const RETRY_DELAYS_MS = [2000, 5000, 8000, 12000, 15000];

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const delayMs = RETRY_DELAYS_MS[attempt - 1] ?? 5000;
    await new Promise(resolve => setTimeout(resolve, delayMs));

    try {
      const response = await axios.get(
        `https://api.hubapi.com/crm/v3/objects/contacts/${hubspotVid}/associations/meetings`,
        {
          headers: { Authorization: `Bearer ${token}` },
          timeout: 10000,
        },
      );
      const results = (response.data as { results?: Array<{ id?: string }> })?.results ?? [];

      if (results.length === 0) {
        logger.warn('getHubSpotMeetingId: no meetings found', { hubspotVid, attempt });
        continue; // retry
      }

      // Pick the meeting with the highest numeric ID - HubSpot IDs are sequential
      // so the largest ID = most recently created meeting.
      const latestId = results.reduce((best, curr) => {
        const currNum = parseInt(curr.id ?? '0', 10);
        const bestNum = parseInt(best ?? '0', 10);
        return currNum > bestNum ? (curr.id ?? '') : best;
      }, '');

      if (latestId) {
        logger.info('getHubSpotMeetingId: found', { hubspotVid, meetingId: latestId, attempt });
        return latestId;
      }
    } catch (err: unknown) {
      logger.warn('getHubSpotMeetingId: attempt failed', {
        hubspotVid,
        attempt,
        error: getErrorMessage(err),
      });
    }
  }

  logger.error('getHubSpotMeetingId: all retries exhausted', { hubspotVid });
  return '';
}

/**
 * Trigger the attendance management system after a successful booking.
 */
export async function triggerAttendanceManagement(params: {
  leadId: string;
  appointmentAt: string;
  appointmentAtLocal?: string;
  phoneNumber: string;
  firstName: string;
  lastName: string;
  hubspotMeetingId: string;
  hubspotContactId: string;
}): Promise<void> {
  const url = process.env.APPOINTMENT_WEBHOOK_URL || 'https://server.example.com/appointment-webhook';
  const token = process.env.ATTENDANCE_MANAGEMENT_TOKEN;
  if (!token) {
    logger.warn('triggerAttendanceManagement: missing ATTENDANCE_MANAGEMENT_TOKEN - skipping');
    return;
  }

  try {
    await axios.post(
      url,
      {
        lead_id: params.leadId,
        appointment_at: params.appointmentAt,
        ...(params.appointmentAtLocal ? { appointment_at_local: params.appointmentAtLocal } : {}),
        phone_number: params.phoneNumber,
        first_name: params.firstName,
        last_name: params.lastName,
        timezone: BUSINESS_TIMEZONE,
        hubspot_meeting_id: params.hubspotMeetingId,
        hubspot_contact_id: params.hubspotContactId,
      },
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        timeout: 10000,
      },
    );
    logger.info('triggerAttendanceManagement: success', { leadId: params.leadId });
  } catch (err: unknown) {
    logger.error('triggerAttendanceManagement failed', {
      leadId: params.leadId,
      error: getErrorMessage(err),
    });
  }
}

/**
 * Generate AI confirmation message after successful booking.
 * For SMS: short 1-2 sentence confirmation.
 * For email: brief professional confirmation.
 */
export async function generateBookingConfirmationMessage(
  conversationHistory: string,
  appointmentTime: string,
  channel: 'sms' | 'email',
): Promise<string> {
  const isSms = channel === 'sms';
  const lengthGuide = isSms
    ? 'Keep it to 1-2 short sentences. Plain text only, no HTML.'
    : 'Keep it brief and professional (3-4 sentences). Plain text only.';

  const prompt = `You are a friendly assistant for ${BUSINESS_NAME}, {PRODUCT_CATEGORY} for {CUSTOMER_TYPE} businesses.
A lead just booked an appointment scheduled for: ${appointmentTime} (${BUSINESS_TIMEZONE}).
Generate a ${channel === 'sms' ? 'SMS' : 'email'} confirmation message to send them.
${lengthGuide}
Do not include a subject line. Just the message body.
${AI_DISCLOSURE}

Recent conversation context:
${conversationHistory.slice(-500)}`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    return reply.trim();
  } catch (err: unknown) {
    logger.error('generateBookingConfirmationMessage failed', { channel, error: getErrorMessage(err) });
    return isSms
      ? `Great news! Your appointment is confirmed for ${appointmentTime}. We look forward to speaking with you!`
      : `Thank you for booking your appointment with ${BUSINESS_NAME}. Your appointment is confirmed for ${appointmentTime}. We look forward to speaking with you soon.`;
  }
}

/**
 * Generate AI apologetic message when booking fails.
 * For SMS: short apologetic message.
 * For email: brief apologetic email.
 */
export async function generateBookingErrorMessage(
  conversationHistory: string,
  channel: 'sms' | 'email',
): Promise<string> {
  const isSms = channel === 'sms';
  const lengthGuide = isSms
    ? 'Keep it to 1-2 short sentences. Plain text only, no HTML.'
    : 'Keep it brief and professional (3-4 sentences). Plain text only.';

  const prompt = `You are a friendly assistant for ${BUSINESS_NAME}, {PRODUCT_CATEGORY} for {CUSTOMER_TYPE} businesses.
We encountered a technical issue and could not book the appointment. Generate an apologetic ${channel === 'sms' ? 'SMS' : 'email'} message asking the lead to try again or contact us directly.
${lengthGuide}
Do not include a subject line. Just the message body.
${AI_DISCLOSURE}

Recent conversation context:
${conversationHistory.slice(-300)}`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    return reply.trim();
  } catch (err: unknown) {
    logger.error('generateBookingErrorMessage failed', { channel, error: getErrorMessage(err) });
    return isSms
      ? `We're sorry, we had a technical issue booking your appointment. Please reply or call us directly and we'll get it sorted right away!`
      : `We apologize for the inconvenience — we encountered a technical issue while trying to book your appointment. Please reply to this email or contact us directly and we will get it scheduled for you right away.`;
  }
}

/**
 * Format a UTC ms timestamp to a human-readable string in the business time zone.
 * e.g. "2:30 PM on Monday, January 14th, 2030"
 */
export function formatAppointmentTimeLocal(utcMs: number): string {
  const date = new Date(utcMs);
  return date.toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}
