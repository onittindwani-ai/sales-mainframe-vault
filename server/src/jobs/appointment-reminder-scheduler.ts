import axios from 'axios';
import { supabase } from '../db/client';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { BUSINESS_TIMEZONE } from '../config/business';

const INSTANTLY_APPOINTMENT_REMINDER_CAMPAIGN =
  process.env.INSTANTLY_APPOINTMENT_REMINDER_CAMPAIGN_ID ?? '';
const MEETING_LINK_FALLBACK = 'Your meeting link was sent in your calendar invite — check your email confirmation.';

interface AppointmentRow {
  id: string;
  lead_id: string;
  lead_first_name: string | null;
  lead_last_name: string | null;
  lead_email: string;
  appointment_at: string;
  hubspot_meeting_id: string | null;
  lead_timezone: string | null;
}

function formatAppointmentDateTime(
  appointmentAt: string,
  timezone: string,
): { appointmentDate: string; appointmentTime: string } {
  const dt = new Date(appointmentAt);
  const tz = timezone || BUSINESS_TIMEZONE;

  const appointmentDate = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(dt);

  const appointmentTime = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(dt);

  return { appointmentDate, appointmentTime };
}

async function getMeetingLinkFromHubSpot(hubspotMeetingId: string): Promise<string | null> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) return null;

  try {
    const response = await axios.get<{ properties: Record<string, string | null> }>(
      `https://api.hubapi.com/crm/v3/objects/meetings/${hubspotMeetingId}`,
      {
        params: {
          properties: [
            'hs_video_conference_url',
            'hs_meeting_video_conference_url',
            'hs_conference_call_join_url',
            'hs_meeting_location',
            'hs_meeting_body',
          ].join(','),
        },
        headers: { Authorization: `Bearer ${token}` },
        timeout: 8000,
      },
    );

    const props = response.data?.properties ?? {};

    // Try dedicated conference URL properties (hs_video_conference_url is the correct one)
    const conferenceUrl =
      props['hs_video_conference_url'] ||
      props['hs_meeting_video_conference_url'] ||
      props['hs_conference_call_join_url'];
    if (conferenceUrl) return conferenceUrl;

    // Fall back to extracting a Google Meet URL from the meeting body
    const body = props['hs_meeting_body'] ?? '';
    const meetMatch = body.match(/https:\/\/meet\.google\.com\/[a-zA-Z0-9-]+/);
    if (meetMatch) return meetMatch[0];

    return null;
  } catch (err) {
    logger.warn('getMeetingLinkFromHubSpot: failed to fetch', {
      hubspotMeetingId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function processAppointmentReminders(): Promise<void> {
  const now = new Date();
  // Capture all appointments within the next 25 hours (covers the T-24h window plus buffer)
  const windowEnd = new Date(now.getTime() + 25 * 60 * 60 * 1000);

  const { data: appointments, error } = await supabase
    .from('appointment_confirmations')
    .select(
      'id, lead_id, lead_first_name, lead_last_name, lead_email, appointment_at, hubspot_meeting_id, lead_timezone',
    )
    .is('instantly_reminder_sent_at', null)
    .not('lead_email', 'is', null)
    .gt('appointment_at', now.toISOString())
    .lte('appointment_at', windowEnd.toISOString());

  if (error) {
    logger.error('processAppointmentReminders: DB query failed', { error });
    return;
  }

  if (!appointments || appointments.length === 0) return;

  logger.info('processAppointmentReminders: processing reminders', { count: appointments.length });

  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) {
    logger.error('processAppointmentReminders: INSTANTLY_API_KEY not set');
    return;
  }

  for (const appt of appointments as AppointmentRow[]) {
    try {
      const firstName = appt.lead_first_name?.trim() ?? '';

      if (!firstName) {
        await notifyError({
          type: 'Appointment Reminder - Missing first_name',
          leadId: appt.lead_id,
          action: 'processAppointmentReminders',
          error: new Error(
            `lead_first_name is null/empty for appointment ${appt.id} (email: ${appt.lead_email}, at: ${appt.appointment_at})`,
          ),
        });
        continue;
      }

      const { appointmentDate, appointmentTime } = formatAppointmentDateTime(
        appt.appointment_at,
        appt.lead_timezone ?? BUSINESS_TIMEZONE,
      );

      // Try to get the meeting join link from HubSpot
      let meetingLink: string | null = null;
      if (appt.hubspot_meeting_id) {
        meetingLink = await getMeetingLinkFromHubSpot(appt.hubspot_meeting_id);
      }

      if (!meetingLink) {
        // Notify but still send the reminder - meeting was confirmed and calendar invite was sent
        await notifyError({
          type: 'Appointment Reminder - meeting_link not found in HubSpot',
          leadId: appt.lead_id,
          action: 'processAppointmentReminders',
          error: new Error(
            `No conference URL found for HubSpot meeting ${appt.hubspot_meeting_id ?? 'null'}. ` +
              `Lead: ${firstName}, email: ${appt.lead_email}, appointment: ${appt.appointment_at}. ` +
              `Using fallback message in Instantly reminder.`,
          ),
        });
        meetingLink = MEETING_LINK_FALLBACK;
      }

      const payload = {
        campaign: INSTANTLY_APPOINTMENT_REMINDER_CAMPAIGN,
        email: appt.lead_email,
        first_name: firstName,
        last_name: appt.lead_last_name ?? '',
        skip_if_in_workspace: false,
        skip_if_in_campaign: true,
        skip_if_in_list: true,
        custom_variables: {
          first_name: firstName,
          appointment_date: appointmentDate,
          appointment_time: appointmentTime,
          meeting_link: meetingLink,
        },
      };

      logger.info('processAppointmentReminders: adding lead to Instantly', {
        leadId: appt.lead_id,
        email: appt.lead_email,
        appointmentAt: appt.appointment_at,
        hasMeetingLink: meetingLink !== MEETING_LINK_FALLBACK,
      });

      await axios.post('https://api.instantly.ai/api/v2/leads', payload, {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      });

      // Mark reminder as sent so scheduler never re-sends
      await supabase
        .from('appointment_confirmations')
        .update({ instantly_reminder_sent_at: new Date().toISOString() })
        .eq('id', appt.id);

      logger.info('processAppointmentReminders: reminder sent successfully', {
        leadId: appt.lead_id,
        appointmentId: appt.id,
        appointmentAt: appt.appointment_at,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('processAppointmentReminders: failed for appointment', {
        appointmentId: appt.id,
        leadId: appt.lead_id,
        error: msg,
      });
      await notifyError({
        type: 'Appointment Reminder - Send Failed',
        leadId: appt.lead_id,
        action: 'processAppointmentReminders',
        error: err,
      });
    }
  }
}
