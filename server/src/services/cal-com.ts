import axios from 'axios';
import { logger } from '../utils/logger';
import { BUSINESS_TIMEZONE } from './business-config';

// ── Constants ─────────────────────────────────────────────────────────────────

// Single default booking calendar for all appointments
export const REP_OWNER_ID = process.env.HUBSPOT_OWNER_ID || '0000000';
export const REP_EVENT_TYPE_ID = Number(process.env.CAL_COM_EVENT_TYPE_ID || 0);
export const REP_BOOKING_LINK = process.env.BOOKING_LINK || 'https://cal.com/your-team/intro-call';

const CAL_COM_API_BASE = 'https://api.cal.com/v2';
const CAL_COM_SLOTS_API_VERSION = '2024-09-04';
const CAL_COM_BOOKINGS_API_VERSION = '2026-02-25';
// All availability fetching, slot display, and appointment time formatting uses the business time zone.
const CALENDAR_TIMEZONE = BUSINESS_TIMEZONE;
const COMPANY_BOOKING_FIELD = process.env.CAL_COM_COMPANY_FIELD || 'company';

// ── Types ─────────────────────────────────────────────────────────────────────

export type CalComOwner = 'default';

export interface CalComBookingParams {
  hubspotVid: string | null | undefined;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber: string;
  startTimeMs: number;
  companyName?: string | null;
  leadId: string;
  campaignType?: string;
}

export interface CalComBookingResult {
  success: boolean;
  uid?: string;
  meetingLink?: string;
  startIso?: string;
  endIso?: string;
  hostName?: string;
  error?: string;
}

// ── Helper ────────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Owner Resolution - all routing goes to the default calendar ──────────────

/**
 * Always returns 'default'. All bookings go to the default calendar.
 * Signature kept for backward compatibility - callers need no changes.
 */
export async function getHubSpotOwnerForLead(_hubspotVid: string): Promise<CalComOwner> {
  return 'default';
}

export function getCalComEventTypeId(_owner: CalComOwner): number {
  return REP_EVENT_TYPE_ID;
}

export function getCalComBookingLink(_owner: CalComOwner): string {
  return REP_BOOKING_LINK;
}

// ── Booking Link (always the default link) ───────────────────────────────────

export async function resolveBookingLink(
  _hubspotVid?: string | null,
): Promise<string> {
  return REP_BOOKING_LINK;
}

// ── Availability ──────────────────────────────────────────────────────────────

/**
 * Fetch available slots from cal.com for the given event type.
 * Returns a human-readable string: "Monday, January 7th: 11:00 AM, 12:00 PM\n..."
 * Throws on any error - cal.com unavailability must stop the cadence.
 */
export async function fetchCalComAvailability(eventTypeId: number): Promise<string> {
  const apiKey = process.env.CAL_COM_API_KEY;
  if (!apiKey) throw new Error('Missing CAL_COM_API_KEY');

  const now = new Date();
  const start = now.toISOString().split('T')[0]!;
  const endDate = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
  const end = endDate.toISOString().split('T')[0]!;

  logger.info('fetchCalComAvailability: fetching slots', { eventTypeId, start, end });

  const response = await axios.get(`${CAL_COM_API_BASE}/slots`, {
    params: {
      eventTypeId,
      start,
      end,
      timeZone: CALENDAR_TIMEZONE,
    },
    headers: {
      'cal-api-version': CAL_COM_SLOTS_API_VERSION,
      Authorization: `Bearer ${apiKey}`,
    },
    timeout: 10000,
  });

  const data = response.data as {
    status?: string;
    data?: Record<string, Array<{ start?: string; time?: string }>>;
  };

  if (data?.status !== 'success' || !data?.data) {
    throw new Error(
      `Cal.com slots API returned unexpected response: ${JSON.stringify(data)}`,
    );
  }

  const slots = data.data;
  const lines: string[] = [];

  for (const [dateKey, slotArr] of Object.entries(slots)) {
    if (!Array.isArray(slotArr) || slotArr.length === 0) continue;

    const dateObj = new Date(`${dateKey}T12:00:00`);
    const dayLabel = dateObj.toLocaleDateString('en-US', {
      timeZone: CALENDAR_TIMEZONE,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });

    const times = slotArr
      .map((s) => {
        const raw = s?.start ?? s?.time;
        if (!raw) return null;
        const t = new Date(raw);
        return t.toLocaleTimeString('en-US', {
          timeZone: CALENDAR_TIMEZONE,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
      })
      .filter((t): t is string => t !== null);

    if (times.length > 0) {
      lines.push(`${dayLabel}: ${times.join(', ')}`);
    }
  }

  const slotsText = lines.join('\n');
  const today = now.toLocaleDateString('en-US', {
    timeZone: CALENDAR_TIMEZONE,
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const note = `NOTE: meetings can only be booked within the next 14 days. Today is ${today}. Do not offer or accept a later date.\n\n`;
  logger.info('fetchCalComAvailability: done', { eventTypeId, daysWithSlots: lines.length });
  return note + slotsText;
}

// ── Booked-time cross-validation ─────────────────────────────────────────────
//
// Returns UTC ms timestamps of all confirmed/upcoming Cal.com bookings in the
// given range. Used to cross-validate slots BEFORE showing them to the AI so
// we never offer a time that already has a booking conflict.
// Fails open - returns empty Set on any error so availability still works.

export async function fetchExistingBookingTimes(
  rangeStartMs: number,
  rangeEndMs: number,
): Promise<Set<number>> {
  const apiKey = process.env.CAL_COM_API_KEY;
  if (!apiKey) return new Set();

  try {
    // Fetch ALL bookings in range - no status filter so we catch unconfirmed/pending
    // bookings too, which still block the calendar even though they don't appear in
    // status=upcoming. We manually exclude only cancelled ones below.
    const response = await axios.get(`${CAL_COM_API_BASE}/bookings`, {
      params: {
        afterStart: new Date(rangeStartMs).toISOString(),
        beforeEnd: new Date(rangeEndMs).toISOString(),
        take: 200,
      },
      headers: {
        'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
        Authorization: `Bearer ${apiKey}`,
      },
      timeout: 10000,
    });

    const bookings = (
      (response.data as { data?: Array<{ start?: string; status?: string }> })?.data ?? []
    );

    const bookedTimes = new Set<number>();
    for (const b of bookings) {
      // Only treat as "blocked" if the booking is NOT cancelled
      if (b.start && b.status !== 'cancelled') {
        const ms = new Date(b.start).getTime();
        if (!isNaN(ms)) bookedTimes.add(ms);
      }
    }

    logger.info('fetchExistingBookingTimes: done', {
      rangeStart: new Date(rangeStartMs).toISOString(),
      rangeEnd: new Date(rangeEndMs).toISOString(),
      bookedCount: bookedTimes.size,
    });

    return bookedTimes;
  } catch (err) {
    logger.warn('fetchExistingBookingTimes: failed - skipping cross-validation', {
      error: err instanceof Error ? err.message : String(err),
    });
    return new Set(); // fail open
  }
}

// ── HubSpot contact update after booking ─────────────────────────────────────

export function formatAppointmentTimeLocal(utcMs: number): string {
  const date = new Date(utcMs);
  const day = parseInt(
    date.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, day: 'numeric' }),
    10,
  );
  const suffix =
    day === 1 || day === 21 || day === 31 ? 'st'
    : day === 2 || day === 22 ? 'nd'
    : day === 3 || day === 23 ? 'rd'
    : 'th';
  const month = date.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, month: 'long' });
  const year = date.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, year: 'numeric' });
  const hour = parseInt(date.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, hour: 'numeric', hour12: false }), 10);
  const minute = date.toLocaleString('en-US', { timeZone: CALENDAR_TIMEZONE, minute: '2-digit' });
  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
  const displayMinute = minute.padStart(2, '0');
  return `${day}${suffix} ${month} ${year} at ${displayHour}:${displayMinute} ${period}`;
}

export async function updateHubSpotContactAfterBooking(params: {
  hubspotVid: string;
  startTimeMs: number;
  meetingLink: string;
  email: string;
  leadId: string;
}): Promise<void> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) {
    logger.warn('updateHubSpotContactAfterBooking: missing HUBSPOT_ACCESS_TOKEN', { leadId: params.leadId });
    return;
  }

  const appointmentDateAndTime = formatAppointmentTimeLocal(params.startTimeMs);

  try {
    await axios.patch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${params.hubspotVid}`,
      {
        properties: {
          appointment_date_and_time: appointmentDateAndTime,
          [process.env.HUBSPOT_MEETING_LINK_PROPERTY || 'meeting_link']: params.meetingLink,
          outbound_contact_status: 'Appointment Booked - Calls',
          work_email: params.email,
        },
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      },
    );
    logger.info('updateHubSpotContactAfterBooking: success', {
      leadId: params.leadId,
      hubspotVid: params.hubspotVid,
      appointmentDateAndTime,
    });
  } catch (err: unknown) {
    logger.error('updateHubSpotContactAfterBooking: failed', {
      leadId: params.leadId,
      hubspotVid: params.hubspotVid,
      error: getErrorMessage(err),
    });
  }
}

// ── Email pre-booking sync ─────────────────────────────────────────────────────

async function getHubSpotContactEmail(hubspotVid: string): Promise<string> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) return '';
  try {
    const response = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${hubspotVid}?properties=email`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
    );
    return (
      (response.data as { properties?: { email?: string } })?.properties?.email
        ?.toLowerCase()
        .trim() ?? ''
    );
  } catch (err) {
    logger.warn('getHubSpotContactEmail: failed', { hubspotVid, error: getErrorMessage(err) });
    return '';
  }
}

export async function syncEmailToHubSpotBeforeBooking(
  hubspotVid: string,
  callerEmail: string,
  leadId: string,
): Promise<void> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token || !callerEmail) return;

  const currentEmail = await getHubSpotContactEmail(hubspotVid);
  const normalizedCaller = callerEmail.toLowerCase().trim();

  if (!currentEmail || currentEmail === normalizedCaller) return;

  logger.warn('syncEmailToHubSpotBeforeBooking: email mismatch - updating HubSpot primary email', {
    leadId,
    hubspotVid,
    currentEmail,
    callerEmail: normalizedCaller,
  });

  try {
    await axios.patch(
      `https://api.hubapi.com/crm/v3/objects/contacts/${hubspotVid}`,
      { properties: { email: callerEmail.trim() } },
      {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        timeout: 10000,
      },
    );
    logger.info('syncEmailToHubSpotBeforeBooking: HubSpot primary email updated', {
      leadId,
      hubspotVid,
      newPrimaryEmail: callerEmail.trim(),
    });
  } catch (err: unknown) {
    logger.error('syncEmailToHubSpotBeforeBooking: PATCH failed - proceeding with booking anyway', {
      leadId,
      hubspotVid,
      error: getErrorMessage(err),
    });
  }
}

// ── Booking ───────────────────────────────────────────────────────────────────

function isSlotConflictError(errMsg: string, responseData: unknown): boolean {
  const haystack = `${errMsg} ${JSON.stringify(responseData ?? '')}`.toLowerCase();
  return (
    haystack.includes('already has booking') ||
    haystack.includes('not available') ||
    haystack.includes('no slots') ||
    (haystack.includes('slot') && haystack.includes('unavailable')) ||
    (haystack.includes('host') && haystack.includes('conflict')) ||
    haystack.includes('too soon') ||
    haystack.includes('minimum booking notice') ||
    haystack.includes('scheduling window')
  );
}

async function attemptCalComPost(
  apiKey: string,
  startIso: string,
  body: Record<string, unknown>,
  logCtx: { leadId: string; owner: string; eventTypeId: number; callId?: string },
): Promise<{
  status?: string;
  data?: {
    uid?: string;
    meetingUrl?: string;
    start?: string;
    end?: string;
    hosts?: Array<{ name?: string }>;
  };
}> {
  try {
    const response = await axios.post(
      `${CAL_COM_API_BASE}/bookings`,
      { ...body, start: startIso },
      {
        headers: {
          'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      },
    );
    return response.data as typeof response.data;
  } catch (axiosErr: unknown) {
    const responseData = (axiosErr as { response?: { data?: unknown } })?.response?.data;
    logger.error('bookViaCalCom: Cal.com API rejected booking', {
      ...logCtx,
      startIso,
      calComResponseBody: responseData,
      error: getErrorMessage(axiosErr),
    });
    throw Object.assign(
      new Error(`Cal.com booking API error (${getErrorMessage(axiosErr)}): ${JSON.stringify(responseData)}`),
      { isSlotConflict: isSlotConflictError(getErrorMessage(axiosErr), responseData), responseData },
    );
  }
}

// ── Direct booking params (no HubSpot) ───────────────────────────────────────

export interface CalComDirectBookingParams {
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber: string;
  startTimeMs: number;
  companyName?: string | null;
  leadId: string;
  callId?: string;
}

/**
 * Book via Cal.com v2 using an explicit eventTypeId - zero HubSpot involvement.
 * No owner lookup, no email sync, no contact property update.
 * Used exclusively by the book-appointment Ultravox tool (default event type).
 */
export async function bookViaCalComDirect(
  eventTypeId: number,
  params: CalComDirectBookingParams,
): Promise<CalComBookingResult> {
  const apiKey = process.env.CAL_COM_API_KEY;
  if (!apiKey) throw new Error('Missing CAL_COM_API_KEY');

  const originalStartIso = new Date(params.startTimeMs).toISOString();
  const resolvedCompanyName = params.companyName?.trim() || 'Business';
  const phone = params.phoneNumber?.trim() || '';
  const safeLastName = params.lastName?.trim() || '.';

  const bodyBase: Record<string, unknown> = {
    eventTypeId,
    attendee: {
      name: `${params.firstName} ${safeLastName}`.trim(),
      email: params.email,
      timeZone: CALENDAR_TIMEZONE,
      language: 'en',
      phoneNumber: phone,
    },
    bookingFieldsResponses: {
      attendeePhoneNumber: phone,
      [COMPANY_BOOKING_FIELD]: resolvedCompanyName,
      smsReminderNumber: phone,
    },
  };

  const logCtx = { leadId: params.leadId, owner: 'default', eventTypeId, callId: params.callId };

  logger.info('bookViaCalComDirect: posting booking', { ...logCtx, startIso: originalStartIso, email: params.email });

  let resp: Awaited<ReturnType<typeof attemptCalComPost>>;

  try {
    resp = await attemptCalComPost(apiKey, originalStartIso, bodyBase, logCtx);
  } catch (firstErr: unknown) {
    const isConflict = (firstErr as { isSlotConflict?: boolean })?.isSlotConflict === true;

    if (!isConflict) {
      throw firstErr;
    }

    logger.warn('bookViaCalComDirect: slot conflict - requested slot is not available', {
      ...logCtx, requestedSlot: originalStartIso,
    });

    const rawData = (firstErr as { responseData?: unknown }).responseData;
    return {
      success: false,
      error: rawData ? JSON.stringify(rawData) : getErrorMessage(firstErr),
    };
  }

  if (resp?.status !== 'success' || !resp?.data?.uid) {
    throw new Error(`Cal.com booking failed: ${JSON.stringify(resp)}`);
  }

  const { uid, meetingUrl: meetingLink = '', start: startIsoResult = originalStartIso, end: endIso = '', hosts } = resp.data;

  logger.info('bookViaCalComDirect: booking successful', {
    ...logCtx,
    uid,
    meetingLink,
  });

  return {
    success: true,
    uid,
    meetingLink,
    startIso: startIsoResult,
    endIso,
    hostName: hosts?.[0]?.name ?? '',
  };
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Book an appointment via cal.com v2 API.
 * Owner is resolved from HubSpot - NO fallback. Wrong calendar = critical error.
 * Slot conflicts return { success: false } - no silent substitution.
 */
export async function bookViaCalCom(
  params: CalComBookingParams,
): Promise<CalComBookingResult> {
  const apiKey = process.env.CAL_COM_API_KEY;
  if (!apiKey) throw new Error('Missing CAL_COM_API_KEY');

  const eventTypeId = REP_EVENT_TYPE_ID;
  const originalStartIso = new Date(params.startTimeMs).toISOString();
  const resolvedCompanyName = params.companyName?.trim() || 'Business';
  const phone = params.phoneNumber?.trim() || '';
  const safeLastName = params.lastName?.trim() || '.';

  const bodyBase: Record<string, unknown> = {
    eventTypeId,
    attendee: {
      name: `${params.firstName} ${safeLastName}`.trim(),
      email: params.email,
      timeZone: CALENDAR_TIMEZONE,
      language: 'en',
      phoneNumber: phone,
    },
    bookingFieldsResponses: {
      attendeePhoneNumber: phone,
      [COMPANY_BOOKING_FIELD]: resolvedCompanyName,
      smsReminderNumber: phone,
    },
  };

  const logCtx = { leadId: params.leadId, owner: 'default', eventTypeId };

  // Sync caller email to HubSpot before booking
  if (params.hubspotVid) {
    await syncEmailToHubSpotBeforeBooking(params.hubspotVid, params.email, params.leadId);
  }

  logger.info('bookViaCalCom: posting booking', { ...logCtx, startIso: originalStartIso, email: params.email });

  let resp: Awaited<ReturnType<typeof attemptCalComPost>>;

  try {
    resp = await attemptCalComPost(apiKey, originalStartIso, bodyBase, logCtx);
  } catch (firstErr: unknown) {
    const isConflict = (firstErr as { isSlotConflict?: boolean })?.isSlotConflict === true;

    if (!isConflict) {
      throw firstErr;
    }

    logger.warn('bookViaCalCom: slot conflict - requested slot is not available', {
      ...logCtx, requestedSlot: originalStartIso,
    });

    const rawData = (firstErr as { responseData?: unknown }).responseData;
    return {
      success: false,
      error: rawData ? JSON.stringify(rawData) : getErrorMessage(firstErr),
    };
  }

  if (resp?.status !== 'success' || !resp?.data?.uid) {
    throw new Error(`Cal.com booking failed: ${JSON.stringify(resp)}`);
  }

  const { uid, meetingUrl: meetingLink = '', start: startIsoResult = originalStartIso, end: endIso = '', hosts } = resp.data;

  logger.info('bookViaCalCom: booking successful', {
    ...logCtx,
    uid,
    meetingLink,
  });

  // Fire-and-forget: update HubSpot contact properties after every successful booking
  if (params.hubspotVid) {
    void updateHubSpotContactAfterBooking({
      hubspotVid: params.hubspotVid,
      startTimeMs: new Date(startIsoResult).getTime(),
      meetingLink: meetingLink ?? '',
      email: params.email,
      leadId: params.leadId,
    });
  }

  return {
    success: true,
    uid,
    meetingLink,
    startIso: startIsoResult,
    endIso,
    hostName: hosts?.[0]?.name ?? '',
  };
}
