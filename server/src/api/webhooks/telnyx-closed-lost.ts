import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { sendClosedLostSms } from '../../services/closed-lost-sms';
import { handleColdSmsReply } from '../../services/cold-sms-conversations';
import type { ColdSmsAiResult } from '../../services/cold-sms-conversations';
import { updateContactProperties, logSmsActivity } from '../../services/hubspot';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import {
  notifyOwnerEscalation,
  notifyOwnerAppointmentBooked,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
  generateBookingConfirmationMessage,
  generateBookingErrorMessage,
} from '../../services/appointment-booking';
import { bookViaCalCom, resolveBookingLink } from '../../services/cal-com';
import { insertClosedLostLog } from '../../db/closed-lost-logs';
import { isWithinSmsWindow, localTimeLabel } from '../../utils/sms-window';
import { logger } from '../../utils/logger';
import { isOptOutSms } from '../../utils/opt-out';

// ── Types ─────────────────────────────────────────────────────────────────────

interface ClosedLostInboundLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  conversation: string | null;
  hubspot_contact_vid: string | null;
  appointment_booked_for: string | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Lead lookup ───────────────────────────────────────────────────────────────

async function findClosedLostLeadByPhone(
  fromNumber: string,
): Promise<ClosedLostInboundLead | null> {
  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, conversation, hubspot_contact_vid, appointment_booked_for')
    .eq('phone', fromNumber)
    .eq('lead_campaign_type', 'Outbound Closed Lost Campaign')
    .limit(1);

  if (error || !data || data.length === 0) {
    logger.warn('findClosedLostLeadByPhone: not found', { fromNumber, error: error?.message });
    return null;
  }
  return data[0] as ClosedLostInboundLead;
}

// ── Conversation helpers ──────────────────────────────────────────────────────

async function getConversationHistory(convId: string | null): Promise<string> {
  if (!convId) return '';
  const { data, error } = await supabase
    .from('conversations')
    .select('all_messages_content')
    .eq('id', convId)
    .single();
  if (error || !data) return '';
  return (data as { all_messages_content: string | null }).all_messages_content ?? '';
}

async function appendConversation(
  convId: string,
  direction: 'Sent' | 'Received',
  text: string,
): Promise<void> {
  const { data: convRow } = await supabase
    .from('conversations')
    .select('all_messages_content')
    .eq('id', convId)
    .single();
  const existing = (convRow as { all_messages_content: string | null } | null)?.all_messages_content ?? '';
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] [${direction}]: ${text}`;
  const updated = existing ? `${existing}\n\n${entry}` : entry;
  await supabase
    .from('conversations')
    .update({ all_messages_content: updated })
    .eq('id', convId);
}

// ── Activate chatback follow-up ───────────────────────────────────────────────

async function activateClosedLostChatback(leadId: string): Promise<void> {
  await supabase
    .from('leads')
    .update({
      cl_chatback_followup_active:  true,
      cl_chatback_last_outbound_at: new Date().toISOString(),
      cl_chatback_followup_count:   0,
    })
    .eq('id', leadId);
}

async function deactivateClosedLostChatback(leadId: string): Promise<void> {
  await supabase
    .from('leads')
    .update({ cl_chatback_followup_active: false })
    .eq('id', leadId);
}

// ── Reply sender wrapper ──────────────────────────────────────────────────────

async function sendReply(
  lead: ClosedLostInboundLead,
  replyText: string,
  stepKey: string,
): Promise<string> {
  try {
    const result = await sendClosedLostSms(
      { id: lead.id, phone: lead.phone, email: lead.email, contact_name: lead.contact_name, company_name: lead.company_name },
      replyText,
      stepKey,
    );
    return result.telnyxMessageId;
  } catch (err) {
    logger.error('telnyx-closed-lost: sendReply failed', { leadId: lead.id, error: getErrorMessage(err) });
    return '';
  }
}

// ── Post-branch actions ───────────────────────────────────────────────────────

async function runPostBranchActions(
  lead: ClosedLostInboundLead,
  inboundText: string,
  replyText: string,
  replyTelnyxId: string,
): Promise<void> {
  // Log inbound SMS
  await insertClosedLostLog({
    lead_id:  lead.id,
    step_key: 'inbound_sms',
    channel:  'sms',
    status:   'received',
    metadata: { inboundText: inboundText.slice(0, 160) },
  });

  // HubSpot inbound SMS activity
  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body:      inboundText,
        direction: 'INBOUND',
      });
    } catch (err) {
      logger.error('telnyx-closed-lost: logSmsActivity failed', { leadId: lead.id, error: getErrorMessage(err) });
    }
  }

  // Append to conversation
  if (lead.conversation) {
    try {
      await appendConversation(lead.conversation, 'Received', inboundText);
      if (replyText) await appendConversation(lead.conversation, 'Sent', replyText);
    } catch (err) {
      logger.warn('telnyx-closed-lost: appendConversation failed', { leadId: lead.id, error: getErrorMessage(err) });
    }
  }

  // Activate chatback follow-up if we sent a reply
  if (replyText && replyTelnyxId) {
    try {
      await activateClosedLostChatback(lead.id);
    } catch (err) {
      logger.warn('telnyx-closed-lost: activateClosedLostChatback failed', { leadId: lead.id, error: getErrorMessage(err) });
    }
  }
}

// ── Tonality branches ─────────────────────────────────────────────────────────

async function handleAppointmentBranch(
  lead: ClosedLostInboundLead,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const conversationContext = `Lead said: ${inboundText}\nAI replied: ${aiResult.responses.message_1}`;
  const datetimeStr         = await extractAppointmentDatetime(conversationContext);

  if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
    const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
    const linkMsg = `Here's the link to grab a time that works for you:\n${bookingLink}\n\nTakes 30 seconds. Looking forward to connecting!`;
    const telnyxId = await sendReply(lead, linkMsg, 'cl_chatback_appointment_link');
    await runPostBranchActions(lead, inboundText, linkMsg, telnyxId);
    return;
  }

  const { formattedTime, standardTime, utcTimestampMs } = parseAppointmentTime(datetimeStr);
  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName  = nameParts.slice(1).join(' ');

  let bookingResult: { success: boolean; uid?: string; meetingLink?: string; error?: string };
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
    const meetingId   = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';
    const confirmMsg  = await generateBookingConfirmationMessage(conversationContext, formattedTime, 'sms');
    const telnyxId    = await sendReply(lead, confirmMsg, 'cl_chatback_booking_confirmed');

    await notifyOwnerAppointmentBooked(lead.contact_name, lead.email, lead.phone, lead.company_name, formattedTime, 'sms');
    await triggerAttendanceManagement({
      leadId:           lead.id,
      appointmentAt:    standardTime,
      phoneNumber:      lead.phone ?? '',
      firstName,
      lastName,
      hubspotMeetingId: meetingId,
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    });

    await supabase.from('leads').update({
      status:                              'Appointment Booked, SMS',
      outreach_status:                     'paused_appointment_booked',
      appointment_booked_for:             formattedTime,
      appointment_booked_for_hubspot_tz:  standardTime,
      hubspot_meeting_link:               meetingLink,
      hubspot_meeting_calendar_event_id:  bookingResult.uid ?? '',
      cal_com_booking_uid:                bookingResult.uid ?? '',
      hubspot_meeting_id:                 meetingId,
      appointment_noshow_followup_sequence_active: false,
    }).eq('id', lead.id);

    if (lead.hubspot_contact_vid) {
      updateContactProperties(lead.hubspot_contact_vid, {
        appointment_date_and_time: formattedTime,
        custom_meeting_link:           meetingLink,
        outbound_contact_status:    'Appointment Booked',
      }).catch((err: unknown) => logger.warn('telnyx-closed-lost: HubSpot appt update failed', { error: getErrorMessage(err) }));
    }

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

    await runPostBranchActions(lead, inboundText, confirmMsg, telnyxId);
  } else {
    const errorMsg = await generateBookingErrorMessage(conversationContext, 'sms');
    const telnyxId = await sendReply(lead, errorMsg, 'cl_chatback_booking_failed');
    await notifyAppointmentBookingFailed(lead.contact_name, lead.email, lead.phone, lead.company_name, formattedTime, 'sms', bookingResult.error ?? 'unknown');
    await runPostBranchActions(lead, inboundText, errorMsg, telnyxId);
  }
}

async function handleGenericBranch(
  lead: ClosedLostInboundLead,
  inboundText: string,
  aiResult: ColdSmsAiResult,
  stepKey: string,
  escalate = false,
): Promise<void> {
  const reply    = aiResult.responses.message_1;
  const telnyxId = await sendReply(lead, reply, stepKey);
  if (escalate) {
    await notifyOwnerEscalation('sms', lead.contact_name, lead.email, lead.phone, lead.company_name, inboundText, aiResult.tonality);
  }
  await runPostBranchActions(lead, inboundText, reply, telnyxId);
}

// Cross-channel pause: stops the Instantly email drip for this lead.
async function pauseClosedLostEmail(leadId: string): Promise<void> {
  try {
    const { data: seqRow } = await supabase
      .from('closed_lost_generated_sequences')
      .select('instantly_lead_id')
      .eq('lead_id', leadId)
      .maybeSingle();
    const instantlyLeadId = (seqRow as { instantly_lead_id?: string | null } | null)?.instantly_lead_id ?? null;
    const apiKey = process.env.INSTANTLY_API_KEY ?? '';
    if (instantlyLeadId && apiKey) {
      await axios.patch(
        `https://api.instantly.ai/api/v2/leads/${instantlyLeadId}`,
        { pl_status: 2 },
        { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 8000 },
      );
      logger.info('telnyx-closed-lost: paused lead in Instantly on SMS reply', { leadId });
    }
  } catch (unsubErr) {
    logger.warn('telnyx-closed-lost: Instantly pause failed (non-fatal)', {
      leadId, error: getErrorMessage(unsubErr),
    });
  }
}

async function handleStopMessagingBranch(
  lead: ClosedLostInboundLead,
  inboundText: string,
): Promise<void> {
  logger.info('telnyx-closed-lost: opt-out received', { leadId: lead.id });
  await supabase.from('leads').update({
    outreach_status:              'opted_out',
    cl_chatback_followup_active:  false,
  }).eq('id', lead.id);
  await runPostBranchActions(lead, inboundText, '', '');
  if (lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, { outbound_contact_status: 'Opted Out' })
      .catch((err: unknown) => logger.warn('telnyx-closed-lost: opt-out HubSpot failed', { error: getErrorMessage(err) }));
  }
}

// ── Tonality router ───────────────────────────────────────────────────────────

async function routeByTonality(
  lead: ClosedLostInboundLead,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const tonality = (aiResult.tonality ?? 'neutral').toLowerCase().trim();
  logger.info('telnyx-closed-lost: routing', { leadId: lead.id, tonality });

  switch (tonality) {
    case 'appointment':
      await handleAppointmentBranch(lead, inboundText, aiResult);
      break;
    case 'send_to_owner':
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_escalate', true);
      break;
    case 'stop_messaging':
      await handleStopMessagingBranch(lead, inboundText);
      break;
    case 'not_interested':
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_not_interested');
      break;
    case 'callback_requested':
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_callback');
      break;
    case 'info_requested':
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_info');
      break;
    case 'positive':
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_positive');
      break;
    default:
      await handleGenericBranch(lead, inboundText, aiResult, 'cl_chatback_neutral');
      break;
  }
}

// ── Core processor ────────────────────────────────────────────────────────────

async function processClosedLostInboundSms(
  fromNumber: string,
  inboundText: string,
): Promise<void> {
  const lead = await findClosedLostLeadByPhone(fromNumber);
  if (!lead) {
    logger.warn('telnyx-closed-lost: no lead found for number', { fromNumber });
    return;
  }

  // Opt-out is recorded at any hour. This path sends nothing back.
  if (isOptOutSms(inboundText)) {
    await handleStopMessagingBranch(lead, inboundText);
    await pauseClosedLostEmail(lead.id);
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('telnyx-closed-lost: lead has future appointment, skipping outreach', {
      leadId: lead.id,
      appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  logger.info('telnyx-closed-lost: inbound SMS received', { leadId: lead.id, fromNumber });

  // Tag campaign if not set
  if (lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, {
      outbound_campaign: 'Outbound Closed Lost Campaign',
    }).catch((err: unknown) => logger.warn('telnyx-closed-lost: campaign tag failed', { error: getErrorMessage(err) }));
  }

  // Deactivate any chatback follow-up cadence since lead replied
  try {
    await deactivateClosedLostChatback(lead.id);
  } catch (err) {
    logger.warn('telnyx-closed-lost: deactivateChatback failed', { leadId: lead.id, error: getErrorMessage(err) });
  }

  const conversationHistory = await getConversationHistory(lead.conversation);

  let aiResult: ColdSmsAiResult;
  try {
    aiResult = await handleColdSmsReply(
      {
        leadId:              lead.id,
        contactName:         lead.contact_name,
        companyName:         lead.company_name,
        email:               lead.email,
        conversationHistory,
      },
      inboundText,
    );
  } catch (err) {
    logger.error('telnyx-closed-lost: AI reply failed', { leadId: lead.id, error: getErrorMessage(err) });
    return;
  }

  // Only send a reply inside the outreach window
  const isStop = aiResult.tonality?.toLowerCase().trim() === 'stop_messaging';
  if (!isStop && !isWithinSmsWindow()) {
    logger.info('telnyx-closed-lost: outside outreach window - skipping AI reply', {
      leadId: lead.id, businessTime: localTimeLabel(),
    });
    return;
  }
  try {
    await routeByTonality(lead, inboundText, aiResult);
  } catch (err) {
    logger.error('telnyx-closed-lost: routeByTonality failed', {
      leadId: lead.id, tonality: aiResult.tonality, error: getErrorMessage(err),
    });
  }

  await pauseClosedLostEmail(lead.id);
}

// ── Webhook entry point ───────────────────────────────────────────────────────

export async function handleTelnyxClosedLostWebhook(req: Request, res: Response): Promise<void> {
  res.status(200).json({ received: true });

  const bodyRaw   = req.body as Record<string, unknown>;
  const dataRaw   = bodyRaw?.['data'] as Record<string, unknown> | undefined;
  const eventType = typeof dataRaw?.['event_type'] === 'string' ? dataRaw['event_type'] : '';
  if (eventType !== 'message.received') {
    logger.debug('telnyx-closed-lost: ignoring non-inbound event', { eventType });
    return;
  }

  const bodyData = (req.body as Record<string, unknown>)?.['data'] as Record<string, unknown> | undefined;
  const payload  = bodyData?.['payload'] as Record<string, unknown> | undefined;
  const fromObj  = payload?.['from'] as Record<string, unknown> | undefined;
  const fromNumber = typeof fromObj?.['phone_number'] === 'string' ? fromObj['phone_number'] : undefined;
  if (!fromNumber) {
    logger.debug('telnyx-closed-lost: no from_number');
    return;
  }

  const inboundText: string = typeof payload?.['text'] === 'string' ? payload['text'] : '';
  if (!inboundText) {
    logger.debug('telnyx-closed-lost: empty message body', { fromNumber });
    return;
  }

  try {
    await processClosedLostInboundSms(fromNumber, inboundText);
  } catch (error: unknown) {
    logger.error('telnyx-closed-lost: unhandled error', { fromNumber, error: getErrorMessage(error) });
  }
}
