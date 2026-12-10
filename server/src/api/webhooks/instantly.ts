import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { updateLeadAfterEmailReply } from '../../db/leads';
import type { Lead } from '../../db/leads';
import { handleEmailReply } from '../../services/conversations';
import type { EmailAiResult } from '../../services/conversations';
import { logSmsActivity, updateContactProperties, getContactByEmail } from '../../services/hubspot';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
  generateBookingConfirmationMessage,
  generateBookingErrorMessage,
} from '../../services/appointment-booking';
import {
  setBookingLinkSent,
  deactivateBookingFollowUps,
} from '../../services/booking-link-tracker';
import { bookViaCalCom, resolveBookingLink } from '../../services/cal-com';
import {
  setChatbackFollowupActive,
  deactivateChatbackFollowup,
} from '../../services/chatback-followup-tracker';
import {
  notifyOwnerEscalation,
  notifyOwnerAppointmentBooked,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { logger } from '../../utils/logger';
import { isOptOutEmail } from '../../utils/opt-out';

const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Convert plain-text email content to clean HTML.
 * - HTML-escapes all special characters
 * - Converts double newlines to paragraph breaks
 * - Converts single newlines to <br>
 * Result looks like a naturally written email, not a wall of text.
 */
function formatEmailHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const normalized = escaped.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const paragraphs = normalized.split(/\n\n+/);
  return paragraphs
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

// ─── logEmailEvent ─────────────────────────────────────────────────────────────

async function logEmailEvent(
  leadEmail: string,
  eventType: string,
  body: Record<string, unknown>,
): Promise<void> {
  const { data, error } = await supabase
    .from('leads')
    .select('id')
    .eq('email', leadEmail)
    .single();

  if (error || !data) {
    logger.warn('logEmailEvent: no lead found for email', { leadEmail, eventType });
    return;
  }

  const leadId = (data as { id: string }).id;

  const { error: rpcError } = await supabase.rpc('mql_log_email_event', {
    p_lead_id: leadId,
    p_event_type: eventType,
    p_email_subject: (body['subject'] as string | undefined) ?? null,
    p_email_body: ((body['body'] ?? body['email_body']) as string | undefined) ?? null,
    p_instantly_lead_id: (body['lead_id'] as string | undefined) ?? null,
  });

  if (rpcError) {
    logger.error('logEmailEvent: rpc failed', { leadId, eventType, error: rpcError });
    return;
  }

  logger.info('logEmailEvent: recorded', { leadId, eventType });
}

// ─── fetchLatestEmailUuid ──────────────────────────────────────────────────────

async function fetchLatestEmailUuid(
  campaignId: string,
  leadEmail: string,
  apiKey: string,
): Promise<string | null> {
  try {
    const resp = await axios.get('https://api.instantly.ai/api/v2/emails', {
      params: { campaign_id: campaignId, lead_email: leadEmail, limit: 1 },
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 8000,
    });
    const emails =
      (resp.data as { items?: Array<{ uuid?: string; id?: string }> })?.items ?? [];
    return emails[0]?.uuid ?? emails[0]?.id ?? null;
  } catch {
    return null;
  }
}

// ─── Tonality branch handlers ─────────────────────────────────────────────────

async function handleAppointmentTonality(
  lead: Lead,
  replyText: string,
  replyUuid: string | null,
  eaccount: string | undefined,
  apiKey: string,
): Promise<void> {
  // 1. Extract appointment datetime from the lead's reply
  const datetimeStr = await extractAppointmentDatetime(replyText);

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ') || firstName;

  // Helper: send email reply via Instantly
  async function sendInstantlyReply(body: string): Promise<void> {
    if (!apiKey || !replyUuid) return;
    try {
      await axios.post(
        'https://api.instantly.ai/api/v2/emails/reply',
        {
          eaccount,
          reply_to_uuid: replyUuid,
          subject: `Re: ${BUSINESS_NAME} Meeting`,
          body: { html: formatEmailHtml(body), text: body },
        },
        { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
      );
      logger.info('handleAppointmentTonality: Instantly reply sent', { leadId: lead.id });
    } catch (replyErr: unknown) {
      logger.error('handleAppointmentTonality: Instantly reply failed', {
        leadId: lead.id,
        error: getErrorMessage(replyErr),
      });
    }
  }

  if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
    // No specific time given - send booking link so they can self-schedule
    const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
    const linkBody =
      `You can choose a time that suits you here:\n` +
      `${bookingLink}\n\n` +
      `Speak soon.`;
    await sendInstantlyReply(linkBody);

    await setBookingLinkSent(lead.id, 'email');

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Booking Link Sent',
        });
      } catch { /* non-fatal */ }
    }

    logger.info('handleAppointmentTonality: no datetime found, sent booking link', { leadId: lead.id });
    return;
  }

  // 2. Parse datetime
  const { formattedTime, standardTime, utcTimestampMs } = parseAppointmentTime(datetimeStr);

  // 3. Book via cal.com
  let bookingResult: { success: boolean; uid?: string; meetingLink?: string; startIso?: string; endIso?: string; hostName?: string; error?: string };
  try {
    bookingResult = await bookViaCalCom({
      hubspotVid: lead.hubspot_contact_vid,
      firstName,
      lastName,
      email: lead.email ?? '',
      phoneNumber: lead.phone ?? '',
      startTimeMs: utcTimestampMs,
      companyName: lead.company_name ?? '',
      leadId: lead.id,
    });
  } catch (bookErr: unknown) {
    bookingResult = { success: false, error: getErrorMessage(bookErr) };
  }

  if (bookingResult.success) {
    const meetingLink = bookingResult.meetingLink ?? '';
    const calendarEventId = bookingResult.uid ?? '';

    // 4a. Get HubSpot meeting ID
    const meetingId = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';

    // 4b. Generate and send confirmation email reply
    const confirmationBody = await generateBookingConfirmationMessage(replyText, formattedTime, 'email');
    await sendInstantlyReply(confirmationBody);

    // 4c. Update leads table
    const { error: leadUpdateErr } = await supabase.from('leads').update({
      status: 'Appointment Booked - Emails',
      outreach_status: 'paused_appointment_booked',
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: standardTime,
      hubspot_meeting_link: meetingLink,
      hubspot_meeting_calendar_event_id: calendarEventId,
      cal_com_booking_uid: calendarEventId,
      hubspot_meeting_id: meetingId,
      appointment_noshow_followup_sequence_active: false,
    }).eq('id', lead.id);

    if (leadUpdateErr) {
      logger.error('handleAppointmentTonality: leads update failed', { leadId: lead.id, error: leadUpdateErr });
    }

    // 4d. Update HubSpot
    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booked - Email',
          appointment_date_and_time: formattedTime,
          custom_meeting_link: meetingLink,
        });
      } catch (hsErr: unknown) {
        logger.error('handleAppointmentTonality: HubSpot update failed', { leadId: lead.id, error: getErrorMessage(hsErr) });
      }
    }

    // 4e. Trigger attendance management
    await triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: standardTime,
      phoneNumber: lead.phone ?? '',
      firstName,
      lastName,
      hubspotMeetingId: meetingId,
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    });

    // 4f. Notify the owner
    await notifyOwnerAppointmentBooked(
      lead.contact_name ?? null,
      lead.email ?? null,
      lead.phone ?? null,
      lead.company_name ?? null,
      formattedTime,
      'email',
    );

    void enrollBookedLeadInOnePagerCampaign({
      id: lead.id,
      email: lead.email ?? null,
      contact_name: lead.contact_name ?? null,
      company_name: lead.company_name ?? null,
    });

    // Stop all follow-up sequences - appointment confirmed
    await stopAllSequencesForAppointment({
      leadId: lead.id,
      email: lead.email,
      instantlyLeadId: (lead as unknown as Record<string, unknown>)['instantly_lead_id'] as string | null,
    });

    logger.info('handleAppointmentTonality: appointment booked successfully', {
      leadId: lead.id,
      formattedTime,
      meetingLink,
    });
  } else {
    // 5. Booking failed
    const errorDetails = bookingResult.error ?? 'unknown';
    const errorJson = JSON.stringify({ error: errorDetails });

    // 5a. Generate and send apologetic email reply
    const errorBody = await generateBookingErrorMessage(replyText, 'email');
    await sendInstantlyReply(errorBody);

    // 5b. Update leads table
    const { error: leadUpdateErr } = await supabase.from('leads').update({
      status: 'Appointment Booking Failed - Emails',
      attempted_to_book_appointment_for: formattedTime,
      hubspot_appointment_booking_failed_error_details: errorJson,
    }).eq('id', lead.id);

    if (leadUpdateErr) {
      logger.error('handleAppointmentTonality: leads failure update failed', { leadId: lead.id, error: leadUpdateErr });
    }

    // 5c. Update HubSpot
    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booking Failed - Email',
        });
      } catch (hsErr: unknown) {
        logger.error('handleAppointmentTonality: HubSpot failure update failed', { leadId: lead.id, error: getErrorMessage(hsErr) });
      }
    }

    // 5d. Notify error
    await notifyAppointmentBookingFailed(
      lead.contact_name ?? null,
      lead.email ?? null,
      lead.phone ?? null,
      lead.company_name ?? null,
      formattedTime,
      'email',
      errorDetails,
    );

    logger.warn('handleAppointmentTonality: appointment booking failed', {
      leadId: lead.id,
      formattedTime,
      error: errorDetails,
    });
  }
}

async function handleEscalationTonality(
  lead: Lead,
  replyText: string,
  aiResponse: string,
): Promise<void> {
  await notifyOwnerEscalation(
    'email',
    lead.contact_name ?? null,
    lead.email ?? null,
    lead.phone ?? null,
    lead.company_name ?? null,
    replyText,
    aiResponse,
  );

  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Escalated to Owner',
      });
    } catch (hsErr: unknown) {
      logger.error('handleEscalationTonality: HubSpot status update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }
}

async function handleNotInterestedTonality(lead: Lead): Promise<void> {
  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Not Interested',
      });
    } catch (hsErr: unknown) {
      logger.error('handleNotInterestedTonality: HubSpot status update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }

  await supabase.from('leads').update({ outreach_status: 'completed' }).eq('id', lead.id);
}

async function handleStopMessagingTonality(
  lead: Lead,
  apiKey: string,
): Promise<void> {
  // Pause lead in Instantly (keeps record, stops sequence)
  if (lead.instantly_lead_id) {
    try {
      await axios.patch(
        `https://api.instantly.ai/api/v2/leads/${lead.instantly_lead_id}`,
        { pl_status: 2 },
        { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 },
      );
    } catch (unsubErr: unknown) {
      logger.error('handleStopMessagingTonality: Instantly pause failed', {
        leadId: lead.id,
        error: getErrorMessage(unsubErr),
      });
    }
  } else {
    logger.warn('handleStopMessagingTonality: no instantly_lead_id, skipping Instantly pause', { leadId: lead.id });
  }

  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Opted Out',
      });
    } catch (hsErr: unknown) {
      logger.error('handleStopMessagingTonality: HubSpot status update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }

  await supabase.from('leads').update({ outreach_status: 'completed' }).eq('id', lead.id);
}

async function updateHubSpotStatusOnly(lead: Lead, status: string): Promise<void> {
  if (!lead.hubspot_contact_vid) return;
  try {
    await updateContactProperties(lead.hubspot_contact_vid, {
      outbound_contact_status: status,
    });
  } catch (hsErr: unknown) {
    logger.error('updateHubSpotStatusOnly failed', {
      leadId: lead.id,
      status,
      error: getErrorMessage(hsErr),
    });
  }
}

// ─── Route tonality to the right handler ─────────────────────────────────────

async function routeTonality(
  lead: Lead,
  replyText: string,
  aiResult: EmailAiResult,
  apiKey: string,
  replyUuid: string | null,
  eaccount: string | undefined,
): Promise<void> {
  switch (aiResult.tonality) {
    case 'appointment':
      await handleAppointmentTonality(lead, replyText, replyUuid, eaccount, apiKey);
      break;

    case 'send_to_owner':
      await handleEscalationTonality(lead, replyText, aiResult.response);
      break;

    case 'not_interested':
      await handleNotInterestedTonality(lead);
      break;

    case 'stop_messaging':
      await handleStopMessagingTonality(lead, apiKey);
      break;

    case 'callback_requested':
      await updateHubSpotStatusOnly(lead, 'Callback Requested');
      // Set timestamp so system knows when to follow up
      try {
        await supabase
          .from('leads')
          .update({ followup_callback_requested_at: new Date().toISOString() })
          .eq('id', lead.id);
      } catch { /* non-fatal */ }
      break;

    case 'info_requested':
      await updateHubSpotStatusOnly(lead, 'Info Requested');
      break;

    case 'positive':
      await updateHubSpotStatusOnly(lead, 'Positive Response');
      break;

    default:
      // neutral or any unknown tonality
      await updateHubSpotStatusOnly(lead, 'Replied to Email');
      break;
  }
}

// ─── processInboundEmail ──────────────────────────────────────────────────────

async function processInboundEmail(
  leadEmail: string,
  replyText: string,
  campaignId: string | undefined,
  rawBody: Record<string, unknown>,
): Promise<void> {
  // 1. Fetch lead from DB
  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, location, hubspotContactSummary, hubspot_contact_vid, outreach_plan, next_outreach_json, next_outreach_at, outreach_status, mql_current_step, last_sms_sent, sms_messages_sent, leadlist_used, hubspot_contact_url, exactLocationToUseForSms, booking_link_sent, booking_link_channel, instantly_lead_id, replied_to_emails_count, appointment_booked_for',
    )
    .eq('email', leadEmail)
    .single();

  if (error || !data) {
    logger.warn('processInboundEmail: no lead found for email', { leadEmail });
    return;
  }

  const lead = data as Lead;

  // Opt-out comes first, before any booking check or AI call.
  if (isOptOutEmail(replyText)) {
    for (const stop of [deactivateChatbackFollowup, deactivateBookingFollowUps]) {
      await stop(lead.id).catch((err: unknown) => {
        logger.error('processInboundEmail: opt-out cleanup failed', { leadId: lead.id, error: getErrorMessage(err) });
      });
    }
    await handleStopMessagingTonality(lead, process.env.INSTANTLY_API_KEY ?? '');
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('processInboundEmail: lead has future appointment, skipping outreach', {
      leadId: lead.id,
      appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  // Deactivate chatback follow-ups - lead has replied, cadence no longer needed
  await deactivateChatbackFollowup(lead.id).catch((err: unknown) => {
    logger.error('processInboundEmail: deactivateChatbackFollowup failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  });

  // Deactivate booking follow-ups if lead replies while a booking link is pending
  if (lead.booking_link_sent) {
    await deactivateBookingFollowUps(lead.id).catch((err: unknown) => {
      logger.error('processInboundEmail: deactivateBookingFollowUps failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    });
  }

  // Resolve HubSpot VID if missing
  if (!lead.hubspot_contact_vid && lead.email) {
    try {
      const contact = await getContactByEmail(lead.email);
      if (contact?.id) lead.hubspot_contact_vid = contact.id;
    } catch { /* non-fatal */ }
  }

  // 2. Get AI reply
  const aiResult = await handleEmailReply(lead, replyText, replyText);

  const apiKey = process.env.INSTANTLY_API_KEY;

  // 3 & 4. Fetch email UUID and send reply
  let replyUuid: string | null = null;
  const eaccount: string | undefined = (rawBody['eaccount'] as string | undefined) ?? undefined;

  if (apiKey && campaignId) {
    replyUuid = await fetchLatestEmailUuid(campaignId, leadEmail, apiKey);

    if (aiResult.tonality !== 'appointment') {
      try {
        await axios.post(
          'https://api.instantly.ai/api/v2/emails/reply',
          {
            eaccount,
            reply_to_uuid: replyUuid,
            subject: `Re: ${(rawBody['subject'] as string | undefined) ?? ''}`,
            body: { html: formatEmailHtml(aiResult.response), text: aiResult.response },
          },
          { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
        );
        logger.info('processInboundEmail: Instantly reply sent', { leadId: lead.id });

        // Activate chatback follow-up cadence (skip for terminal tonalities)
        const TERMINAL_TONALITIES = ['not_interested', 'stop_messaging'];
        if (!TERMINAL_TONALITIES.includes(aiResult.tonality)) {
          try {
            await setChatbackFollowupActive(lead.id, 'email', replyUuid, eaccount ?? null);
          } catch (chatbackErr: unknown) {
            logger.error('processInboundEmail: setChatbackFollowupActive failed', {
              leadId: lead.id,
              error: chatbackErr instanceof Error ? chatbackErr.message : String(chatbackErr),
            });
          }
        }
      } catch (replyError: unknown) {
        logger.error('processInboundEmail: Instantly reply failed', {
          leadId: lead.id,
          error: getErrorMessage(replyError),
        });
      }
    }
  } else {
    logger.warn('processInboundEmail: skipping Instantly reply', {
      hasApiKey: Boolean(apiKey),
      hasCampaignId: Boolean(campaignId),
      leadId: lead.id,
    });
  }

  // 5. Tonality routing (8-branch)
  await routeTonality(lead, replyText, aiResult, apiKey ?? '', replyUuid, eaccount);

  // 6. Post-branch updates

  // Cross-channel pause: email reply stops MQL scheduled outreach (SMS/calls)
  // Use neq guard so a booking that set 'paused_appointment_booked' is not overwritten
  try {
    await supabase.from('leads').update({ outreach_status: 'completed' }).eq('id', lead.id).neq('outreach_status', 'paused_appointment_booked');
  } catch (err: unknown) {
    logger.error('processInboundEmail: cross-channel outreach_status update failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
  }

  // updateLeadAfterEmailReply
  await updateLeadAfterEmailReply(lead.id, replyText);

  // Update leads table columns
  const { error: updateLeadError } = await supabase
    .from('leads')
    .update({
      email_replied_to: true,
      last_reply_from_lead: replyText,
      replied_to_emails_count: (lead.replied_to_emails_count ?? 0) + 1,
    })
    .eq('id', lead.id);

  if (updateLeadError) {
    logger.error('processInboundEmail: leads table update failed', {
      leadId: lead.id,
      error: updateLeadError,
    });
  }

  // Increment email analytics
  const { error: analyticsError } = await supabase.rpc('increment_email_analytics', {
    p_date: new Date().toISOString().split('T')[0],
    p_replied: 1,
  });

  if (analyticsError) {
    logger.error('processInboundEmail: increment_email_analytics rpc failed', {
      leadId: lead.id,
      error: analyticsError,
    });
  }

  // Append to conversation
  void (async () => {
    try {
      await supabase.rpc('mql_append_email_message', {
        p_lead_id: String(lead.id),
        p_message_text: replyText,
        p_direction: 'received',
      });
      await supabase.rpc('mql_append_email_message', {
        p_lead_id: String(lead.id),
        p_message_text: aiResult.response,
        p_direction: 'sent',
      });
    } catch (convErr: unknown) {
      logger.error('processInboundEmail: conversation append failed', {
        leadId: lead.id,
        error: getErrorMessage(convErr),
      });
    }
  })();

  // HubSpot engagement log
  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: `[Email reply]: ${replyText}`,
        direction: 'INBOUND',
      });
    } catch (hsError: unknown) {
      logger.error('processInboundEmail: HubSpot log failed', {
        leadId: lead.id,
        error: getErrorMessage(hsError),
      });
    }

    // Update HubSpot contact fields: email_replied_to + last_reply_from_lead + step tracking
    try {
      const emailStep = String(rawBody['step'] ?? rawBody['sequence_number'] ?? rawBody['step_index'] ?? '');
      const emailVariant = String(rawBody['variant_label'] ?? rawBody['variant'] ?? rawBody['ab_label'] ?? '');
      const hsProps: Record<string, string> = {
        email_replied_to: 'true',
        replied_to_email_or_not: 'true',
        last_reply_from_lead: replyText,
      };
      if (emailStep) hsProps['last_email_replied_to_step'] = emailStep;
      if (emailVariant) hsProps['last_email_replied_to_variant'] = emailVariant;
      await updateContactProperties(lead.hubspot_contact_vid, hsProps);
    } catch (hsErr: unknown) {
      logger.error('processInboundEmail: HubSpot property update failed', {
        leadId: lead.id,
        error: getErrorMessage(hsErr),
      });
    }
  }
}

// ─── handleInstantlyWebhook (public export) ───────────────────────────────────

export async function handleInstantlyWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  res.status(200).json({ received: true });

  const body = req.body as Record<string, unknown>;
  const eventType = body['event_type'] as string | undefined;

  // Handle email tracking events (sent, opened, clicked)
  if (
    eventType === 'email_sent' ||
    eventType === 'email_opened' ||
    eventType === 'email_link_clicked'
  ) {
    const leadEmail =
      (body['lead_email'] as string | undefined) ??
      (body['email'] as string | undefined);

    if (leadEmail) {
      try {
        await logEmailEvent(leadEmail, eventType, body);
      } catch (err: unknown) {
        logger.error('handleInstantlyWebhook: logEmailEvent failed', {
          leadEmail,
          eventType,
          error: getErrorMessage(err),
        });
      }
    } else {
      logger.debug('handleInstantlyWebhook: email event missing lead email', { eventType });
    }
    return;
  }

  // Handle reply events
  const leadEmail: string | undefined =
    (body['lead_email'] as string | undefined) ??
    (body['email'] as string | undefined);

  if (!leadEmail) {
    logger.debug('handleInstantlyWebhook: no lead_email in payload');
    return;
  }

  const replyText: string =
    (body['reply_text'] as string | undefined) ??
    (body['message'] as string | undefined) ??
    (body['body'] as string | undefined) ??
    '';

  const campaignId: string | undefined = body['campaign_id'] as string | undefined;

  try {
    await processInboundEmail(leadEmail, replyText, campaignId, body);
  } catch (error: unknown) {
    logger.error('handleInstantlyWebhook: processing failed', {
      leadEmail,
      error: getErrorMessage(error),
    });
  }
}
