import axios, { AxiosError } from 'axios';
import { supabase } from '../db/client';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { assertSystemActive } from '../utils/system-guard';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { BUSINESS_NAME, REP_NAME } from '../config/business';

interface AppointmentLeadRow {
  id: string;
  contact_name: string | null;
  phone: string | null;
  lead_campaign_type: string | null;
  hubspot_meeting_link: string | null;
  appointment_booked_for_hubspot_tz: string | null;
}

interface ResolvedVars {
  firstName: string;
  repName: string;
  meetingLink: string;
  meetingLinkSource: 'hubspot_meeting_link' | 'fallback';
  firstNameSource: 'contact_name' | 'fallback';
}

interface TelnyxConfig {
  from: string;
  profileId: string;
  label: string;
}

interface SendResult {
  telnyxMessageId: string;
  telnyxStatus: string;
  requestBody: Record<string, unknown>;
  responseData: Record<string, unknown>;
}

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function resolveVars(lead: AppointmentLeadRow): ResolvedVars {
  const rawName = lead.contact_name?.trim() ?? '';
  const firstName = rawName ? (rawName.split(/\s+/)[0] ?? 'there') : 'there';
  const firstNameSource: ResolvedVars['firstNameSource'] = rawName ? 'contact_name' : 'fallback';

  const repName = REP_NAME;

  const rawLink = lead.hubspot_meeting_link?.trim() ?? '';
  const meetingLink = rawLink || 'Your meeting link is in your email invite.';
  const meetingLinkSource: ResolvedVars['meetingLinkSource'] = rawLink
    ? 'hubspot_meeting_link'
    : 'fallback';

  return { firstName, repName, meetingLink, meetingLinkSource, firstNameSource };
}

function normalizePhone(raw: string | null): string {
  if (!raw?.trim()) throw new Error('No phone number');
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    if (digits.length === 10) return `+1${digits}`;
    return `+${digits}`;
  }
  return digits.length === 10 ? `+1${digits}` : `+${digits}`;
}

function getTelnyxConfig(leadType: string | null): TelnyxConfig {
  const type = (leadType ?? '').toLowerCase();

  if (type.includes('closed') || type.includes('lost')) {
    return {
      from: process.env.CLOSED_LOST_TELNYX_FROM_NUMBER ?? '',
      profileId: process.env.CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID ?? '',
      label: 'closed-lost',
    };
  }

  if (type.includes('cold')) {
    return {
      from: process.env.COLD_SMS_TELNYX_FROM_NUMBER ?? '',
      profileId: process.env.COLD_SMS_TELNYX_MESSAGING_PROFILE_ID ?? '',
      label: 'cold',
    };
  }

  // MQL, mqlHubspotList, noshow, and all other types → MQL number
  return {
    from: process.env.TELNYX_FROM_NUMBER ?? '',
    profileId: process.env.TELNYX_MESSAGING_PROFILE_ID ?? '',
    label: 'mql',
  };
}

async function sendReminderSms(
  lead: AppointmentLeadRow,
  message: string,
  reminderType: '24h' | '2h',
): Promise<SendResult> {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) throw new Error('TELNYX_API_KEY not set');

  const config = getTelnyxConfig(lead.lead_campaign_type);
  if (!config.from || !config.profileId) {
    throw new Error(
      `Missing Telnyx FROM config for lead_type="${lead.lead_campaign_type}" (${config.label}) - ` +
      `check env vars: from=${config.from ? 'set' : 'MISSING'}, profileId=${config.profileId ? 'set' : 'MISSING'}`,
    );
  }

  const toPhone = normalizePhone(lead.phone);

  const requestBody = {
    to: toPhone,
    from: config.from,
    text: message,
    messaging_profile_id: config.profileId,
  };

  logger.info('appt-sms-reminders: telnyx request', {
    reminderType,
    leadId: lead.id,
    leadType: lead.lead_campaign_type,
    campaignLabel: config.label,
    appointmentAt: lead.appointment_booked_for_hubspot_tz,
    requestBody: {
      to: toPhone,
      from: config.from,
      messaging_profile_id: config.profileId,
      text_length: message.length,
      text_preview: message.slice(0, 120),
    },
  });

  assertSystemActive('appt-sms-reminders:sendReminderSms');
  try {
    const response = await axios.post(
      'https://api.telnyx.com/v2/messages',
      requestBody,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    const responseData = (response.data ?? {}) as Record<string, unknown>;
    const dataField = (responseData['data'] ?? {}) as Record<string, unknown>;
    const telnyxMessageId = (dataField['id'] as string | undefined) ?? '';
    const telnyxStatus    = (dataField['to'] as Array<Record<string, unknown>> | undefined)?.[0]?.['status'] as string ?? '';

    logger.info('appt-sms-reminders: telnyx response - SUCCESS', {
      reminderType,
      leadId: lead.id,
      telnyxMessageId,
      telnyxStatus,
      httpStatus: response.status,
      to: toPhone,
      from: config.from,
      campaignLabel: config.label,
    });

    return { telnyxMessageId, telnyxStatus, requestBody, responseData };
  } catch (err: unknown) {
    const httpStatus = err instanceof AxiosError ? err.response?.status : undefined;
    const responseBody = err instanceof AxiosError
      ? (err.response?.data as Record<string, unknown> | undefined)
      : undefined;

    logger.error('appt-sms-reminders: telnyx response - FAILED', {
      reminderType,
      leadId: lead.id,
      to: toPhone,
      from: config.from,
      campaignLabel: config.label,
      httpStatus,
      responseBody,
      error: getErrorMessage(err),
    });

    throw err;
  }
}

function build24hMessage(lead: AppointmentLeadRow, vars: ResolvedVars): string {
  return (
    `Hi ${vars.firstName}, this is ${vars.repName} from ${BUSINESS_NAME}. ` +
    `This is a friendly reminder about our upcoming meeting in 24 hours from now\n\n` +
    `Meeting link: ${vars.meetingLink}\n\n` +
    `See you then.`
  );
}

function build2hMessage(vars: ResolvedVars): string {
  return (
    `Hey ${vars.firstName}. Quick reminder, we are set to meet in an hour.\n\n` +
    `Here's your link just in case: ${vars.meetingLink}.\n\n` +
    `See you soon.`
  );
}

async function process24hReminders(): Promise<void> {
  // 1-hour window centred on T-24h; idempotent via appt_sms_24h_sent_at
  const windowStart = new Date(Date.now() + 23.5 * 60 * 60 * 1000).toISOString();
  const windowEnd   = new Date(Date.now() + 24.5 * 60 * 60 * 1000).toISOString();

  const { data: leads, error } = await supabase
    .from('leads')
    .select('id, contact_name, phone, lead_campaign_type, hubspot_meeting_link, appointment_booked_for_hubspot_tz')
    .not('appointment_booked_for_hubspot_tz', 'is', null)
    .not('phone', 'is', null)
    .is('appt_sms_24h_sent_at', null)
    .gte('appointment_booked_for_hubspot_tz', windowStart)
    .lte('appointment_booked_for_hubspot_tz', windowEnd);

  if (error) {
    logger.error('appt-sms-reminders: 24h DB query failed', {
      error: error.message,
      windowStart,
      windowEnd,
    });
    return;
  }

  if (!leads || leads.length === 0) {
    logger.debug('appt-sms-reminders: no 24h reminders due', { windowStart, windowEnd });
    return;
  }

  logger.info('appt-sms-reminders: 24h batch start', {
    count: leads.length,
    windowStart,
    windowEnd,
  });

  for (const lead of leads as AppointmentLeadRow[]) {
    const vars = resolveVars(lead);

    logger.info('appt-sms-reminders: 24h variables resolved', {
      leadId: lead.id,
      leadType: lead.lead_campaign_type,
      phone: lead.phone,
      appointmentAt: lead.appointment_booked_for_hubspot_tz,
      resolvedVars: {
        firstName: vars.firstName,
        firstNameSource: vars.firstNameSource,
        repName: vars.repName,
        meetingLink: vars.meetingLink,
        meetingLinkSource: vars.meetingLinkSource,
      },
    });

    try {
      const message = build24hMessage(lead, vars);

      logger.info('appt-sms-reminders: 24h message built', {
        leadId: lead.id,
        messageLength: message.length,
        message,
      });

      await sendReminderSms(lead, message, '24h');

      await supabase
        .from('leads')
        .update({ appt_sms_24h_sent_at: new Date().toISOString() })
        .eq('id', lead.id);

      logger.info('appt-sms-reminders: 24h SMS complete - marked sent', { leadId: lead.id });
    } catch (err) {
      logger.error('appt-sms-reminders: 24h SMS failed for lead', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
      await notifyError({
        type: 'Appointment SMS Reminder 24h - Send Failed',
        leadId: lead.id,
        action: 'process24hReminders',
        error: err,
      });
    }
  }

  logger.info('appt-sms-reminders: 24h batch done', { count: leads.length });
}

async function process2hReminders(): Promise<void> {
  // 30-minute window centred on T-2h; idempotent via appt_sms_2h_sent_at
  const windowStart = new Date(Date.now() + 1.75 * 60 * 60 * 1000).toISOString();
  const windowEnd   = new Date(Date.now() + 2.25 * 60 * 60 * 1000).toISOString();

  const { data: leads, error } = await supabase
    .from('leads')
    .select('id, contact_name, phone, lead_campaign_type, hubspot_meeting_link, appointment_booked_for_hubspot_tz')
    .not('appointment_booked_for_hubspot_tz', 'is', null)
    .not('phone', 'is', null)
    .is('appt_sms_2h_sent_at', null)
    .gte('appointment_booked_for_hubspot_tz', windowStart)
    .lte('appointment_booked_for_hubspot_tz', windowEnd);

  if (error) {
    logger.error('appt-sms-reminders: 2h DB query failed', {
      error: error.message,
      windowStart,
      windowEnd,
    });
    return;
  }

  if (!leads || leads.length === 0) {
    logger.debug('appt-sms-reminders: no 2h reminders due', { windowStart, windowEnd });
    return;
  }

  logger.info('appt-sms-reminders: 2h batch start', {
    count: leads.length,
    windowStart,
    windowEnd,
  });

  for (const lead of leads as AppointmentLeadRow[]) {
    const vars = resolveVars(lead);

    logger.info('appt-sms-reminders: 2h variables resolved', {
      leadId: lead.id,
      leadType: lead.lead_campaign_type,
      phone: lead.phone,
      appointmentAt: lead.appointment_booked_for_hubspot_tz,
      resolvedVars: {
        firstName: vars.firstName,
        firstNameSource: vars.firstNameSource,
        repName: vars.repName,
        meetingLink: vars.meetingLink,
        meetingLinkSource: vars.meetingLinkSource,
      },
    });

    try {
      const message = build2hMessage(vars);

      logger.info('appt-sms-reminders: 2h message built', {
        leadId: lead.id,
        messageLength: message.length,
        message,
      });

      await sendReminderSms(lead, message, '2h');

      await supabase
        .from('leads')
        .update({ appt_sms_2h_sent_at: new Date().toISOString() })
        .eq('id', lead.id);

      logger.info('appt-sms-reminders: 2h SMS complete - marked sent', { leadId: lead.id });
    } catch (err) {
      logger.error('appt-sms-reminders: 2h SMS failed for lead', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
      await notifyError({
        type: 'Appointment SMS Reminder 2h - Send Failed',
        leadId: lead.id,
        action: 'process2hReminders',
        error: err,
      });
    }
  }

  logger.info('appt-sms-reminders: 2h batch done', { count: leads.length });
}

export async function processAppointmentSmsReminders(): Promise<void> {
  if (!isWithinSmsWindow()) {
    logger.debug('appt-sms-reminders: outside outreach window (10am-6pm business time), skipping tick', {
      businessTime: localTimeLabel(),
    });
    return;
  }
  logger.info('appt-sms-reminders: tick started');
  await Promise.allSettled([
    process24hReminders(),
    process2hReminders(),
  ]);
  logger.info('appt-sms-reminders: tick complete');
}
