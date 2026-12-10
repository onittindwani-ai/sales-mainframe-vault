import axios from 'axios';
import { supabase } from '../db/client';
import type { Lead } from '../db/leads';
import { sendSms } from './sms';
import { updateContactProperties } from './hubspot';
import { triggerAttendanceManagement } from './appointment-booking';
import { notifyOwnerAppointmentBooked } from '../utils/notifications';
import { stopAllSequencesForAppointment } from './stop-sequences';
import { logger } from '../utils/logger';
import { REP_BOOKING_LINK } from './cal-com';
import { BUSINESS_TIMEZONE, timeZoneLabel } from './business-config';

export const HUBSPOT_BOOKING_LINK = REP_BOOKING_LINK;
export { resolveBookingLink } from './cal-com';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── DB State Helpers ─────────────────────────────────────────────────────────

/**
 * Mark that a booking link was sent to this lead.
 * Resets follow-up counters and starts the 30-min HubSpot poll window.
 */
export async function setBookingLinkSent(
  leadId: string,
  channel: 'email' | 'sms',
): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({
      booking_link_sent: true,
      booking_link_sent_at: new Date().toISOString(),
      booking_follow_up_count: 0,
      booking_deactivated: false,
      hubspot_poll_done: false,
      booking_link_channel: channel,
      status: 'Booking Link Sent',
    })
    .eq('id', leadId);

  if (error) {
    logger.error('setBookingLinkSent failed', { leadId, channel, error });
    throw new Error(`setBookingLinkSent failed: ${error.message}`);
  }
  logger.info('setBookingLinkSent: done', { leadId, channel });
}

/**
 * Stop all pending follow-ups for this lead.
 * Called when lead replies to any message OR when booking is confirmed.
 */
export async function deactivateBookingFollowUps(leadId: string): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({
      booking_link_sent: false,
      booking_deactivated: true,
      booking_follow_up_count: 0,
    })
    .eq('id', leadId);

  if (error) {
    logger.error('deactivateBookingFollowUps failed', { leadId, error });
  }
}

// ─── HubSpot Poll ─────────────────────────────────────────────────────────────

export interface HubSpotPollResult {
  found: boolean;
  meetingId: string;
  meetingUrl: string;
  startTimeMs: number;
  ownerFirstName: string;
  formattedTime: string;
  standardTime: string;
}

const EMPTY_POLL: HubSpotPollResult = {
  found: false,
  meetingId: '',
  meetingUrl: '',
  startTimeMs: 0,
  ownerFirstName: '',
  formattedTime: '',
  standardTime: '',
};

/**
 * One-time HubSpot poll to check if the lead booked via the link.
 * Looks for any meeting on the contact created after bookingLinkSentAt.
 */
export async function pollHubSpotForBooking(
  hubspotVid: string,
  bookingLinkSentAt: string,
): Promise<HubSpotPollResult> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token || !hubspotVid) return { ...EMPTY_POLL };

  try {
    const assocResp = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${hubspotVid}/associations/meetings`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
    );
    const meetingIds =
      (assocResp.data as { results?: Array<{ id?: string }> })?.results ?? [];

    const sentAtMs = new Date(bookingLinkSentAt).getTime();

    for (const { id: meetingId } of meetingIds) {
      if (!meetingId) continue;

      const meetingResp = await axios.get(
        `https://api.hubapi.com/crm/v3/objects/meetings/${meetingId}?properties=hs_meeting_start_time,hubspot_owner_id,hs_meeting_external_url`,
        { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
      );
      const props =
        (meetingResp.data as { properties?: Record<string, string> })?.properties ?? {};
      const startTimeMs = props['hs_meeting_start_time']
        ? parseInt(props['hs_meeting_start_time'], 10)
        : 0;

      if (startTimeMs > sentAtMs) {
        const ownerId = props['hubspot_owner_id'] ?? '';
        let ownerFirstName = 'our team';

        if (ownerId) {
          try {
            const ownerResp = await axios.get(
              `https://api.hubapi.com/crm/v3/owners/${ownerId}`,
              { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 },
            );
            ownerFirstName =
              (ownerResp.data as { firstName?: string })?.firstName ?? 'our team';
          } catch {
            // non-fatal - fall back to "our team"
          }
        }

        const startDate = new Date(startTimeMs);
        const formattedTime = startDate.toLocaleString('en-US', {
          timeZone: BUSINESS_TIMEZONE,
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
        const standardTime = startDate.toISOString();

        const meetingUrl = props['hs_meeting_external_url'] ?? '';
        logger.info('pollHubSpotForBooking: booking detected', {
          hubspotVid,
          meetingId,
          meetingUrl,
          formattedTime,
        });
        return { found: true, meetingId, meetingUrl, startTimeMs, ownerFirstName, formattedTime, standardTime };
      }
    }
  } catch (err: unknown) {
    logger.error('pollHubSpotForBooking failed', { hubspotVid, error: getErrorMessage(err) });
  }

  return { ...EMPTY_POLL };
}

// ─── Booking via Link Confirmation ────────────────────────────────────────────

/**
 * Full confirmation flow after the HubSpot poll detects a booking.
 * Sends SMS confirmation, updates DB + HubSpot, triggers attendance management.
 */
export async function handleBookingViaLink(
  lead: Lead,
  poll: HubSpotPollResult,
): Promise<void> {
  const { meetingId, meetingUrl, formattedTime, standardTime, ownerFirstName, startTimeMs } = poll;

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ');
  const channel = (lead.booking_link_channel as 'email' | 'sms' | null) ?? 'sms';
  const statusLabel =
    channel === 'email' ? 'Appointment Booked - Email' : 'Appointment Booked - SMS';

  const confirmMsg =
    `Awesome, just saw you grabbed a time — you're confirmed for ${formattedTime} (${timeZoneLabel(new Date(startTimeMs))})!\n\n` +
    `You'll be speaking with ${ownerFirstName} from our team. Quick 15-minute call, no fluff. See you then!`;

  // Send confirmation via SMS (cron context - no email reply UUID available)
  if (lead.phone) {
    try {
      await sendSms(lead, confirmMsg);
    } catch (err: unknown) {
      logger.error('handleBookingViaLink: sendSms failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  // Update leads table
  // Note: hubspot_meeting_calendar_event_id (cal.com uid) is NOT set here because
  // the user booked directly via the link - we never called bookViaCalCom.
  const { error: leadErr } = await supabase
    .from('leads')
    .update({
      status: statusLabel,
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: standardTime,
      hubspot_meeting_id: meetingId,
      hubspot_meeting_link: meetingUrl,
      booking_link_sent: false,
      booking_deactivated: true,
      appointment_noshow_followup_sequence_active: false,
    })
    .eq('id', lead.id);

  if (leadErr) {
    logger.error('handleBookingViaLink: leads update failed', { leadId: lead.id, error: leadErr });
  }

  // Stop all follow-up sequences - appointment confirmed
  await stopAllSequencesForAppointment({
    leadId: lead.id,
    email: lead.email,
    instantlyLeadId: (lead as unknown as Record<string, unknown>)['instantly_lead_id'] as string | null,
  });

  // Update HubSpot
  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: statusLabel,
        appointment_date_and_time: formattedTime,
      });
    } catch (hsErr: unknown) {
      logger.error('handleBookingViaLink: HubSpot update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }

  // Trigger attendance management
  await triggerAttendanceManagement({
    leadId: lead.id,
    appointmentAt: standardTime,
    phoneNumber: lead.phone ?? '',
    firstName,
    lastName,
    hubspotMeetingId: meetingId,
    hubspotContactId: lead.hubspot_contact_vid ?? '',
  });

  // Notify the account owner
  await notifyOwnerAppointmentBooked(
    lead.contact_name,
    lead.email,
    lead.phone,
    lead.company_name,
    formattedTime,
    channel,
  );

  logger.info('handleBookingViaLink: booking confirmed', { leadId: lead.id, formattedTime });
}

// ─── Follow-up Messages ───────────────────────────────────────────────────────

const FOLLOW_UP_MESSAGES: Record<1 | 2 | 3, string> = {
  1: 'Did you get a chance to look at the link? Still happy to get you on the calendar.',
  2: "Just wanted to check in — if timing's tricky, I can also find a slot for you. Just let me know what works.",
  3: "Last check — if this isn't a fit right now, totally fine. Just didn't want to leave you hanging.",
};

/**
 * Send follow-up #1, #2, or #3 via SMS and increment the follow-up count.
 */
export async function sendBookingFollowUp(
  lead: Lead,
  followUpNumber: 1 | 2 | 3,
): Promise<void> {
  const message = FOLLOW_UP_MESSAGES[followUpNumber];

  if (!lead.phone) {
    logger.warn('sendBookingFollowUp: lead has no phone, skipping', {
      leadId: lead.id,
      followUpNumber,
    });
    return;
  }

  try {
    await sendSms(lead, message);
    logger.info('sendBookingFollowUp: SMS sent', { leadId: lead.id, followUpNumber });
  } catch (err: unknown) {
    logger.error('sendBookingFollowUp: sendSms failed', {
      leadId: lead.id,
      followUpNumber,
      error: getErrorMessage(err),
    });
    throw err;
  }

  const { error } = await supabase
    .from('leads')
    .update({
      booking_follow_up_count: followUpNumber,
      booking_last_follow_up_at: new Date().toISOString(),
    })
    .eq('id', lead.id);

  if (error) {
    logger.error('sendBookingFollowUp: DB update failed', { leadId: lead.id, error });
  }
}
