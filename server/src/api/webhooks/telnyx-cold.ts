import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { sendColdSms } from '../../services/cold-sms';
import { handleColdSmsReply } from '../../services/cold-sms-conversations';
import type { ColdSmsAiResult } from '../../services/cold-sms-conversations';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
  generateBookingConfirmationMessage,
  generateBookingErrorMessage,
} from '../../services/appointment-booking';
import { bookViaCalCom, resolveBookingLink } from '../../services/cal-com';
import { updateContactProperties, logSmsActivity } from '../../services/hubspot';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import {
  notifyOwnerAppointmentBooked,
  notifyOwnerEscalation,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { isWithinSmsWindow, localTimeLabel } from '../../utils/sms-window';
import { logger } from '../../utils/logger';
import { coldLog } from '../../utils/cold-leads-logger';
import { isOptOutSms } from '../../utils/opt-out';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const RETRY_ATTEMPTS = 5;
const RETRY_DELAY_MS = 5000;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Lead shape for cold inbound ─────────────────────────────────────────────

interface ColdLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  location: string | null;
  conversation: string | null;
  cold_sms_status: string | null;
  cold_sms_current_step: number;
  mqlLeadNewOrExisting: string | null;
  hubspot_contact_vid: string | null;
  instantly_lead_id: string | null;
  appointment_booked_for: string | null;
}

// ─── Lead Lookup with Retry ───────────────────────────────────────────────────

async function findColdLeadByPhone(fromNumber: string): Promise<ColdLead | null> {
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
    const { data, error } = await supabase
      .from('leads')
      .select(
        'id, contact_name, email, phone, company_name, location, conversation, cold_sms_status, cold_sms_current_step, mqlLeadNewOrExisting, hubspot_contact_vid, instantly_lead_id, appointment_booked_for',
      )
      .eq('phone', fromNumber)
      .is('mqlLeadNewOrExisting', null)
      .single();

    if (!error && data) {
      return data as ColdLead;
    }

    logger.warn('findColdLeadByPhone: attempt failed', {
      fromNumber,
      attempt,
      error: error?.message,
    });

    if (attempt < RETRY_ATTEMPTS) {
      await sleep(RETRY_DELAY_MS);
    }
  }

  logger.error('findColdLeadByPhone: all attempts exhausted', { fromNumber });
  return null;
}

// ─── Conversation fetch helper ────────────────────────────────────────────────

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

// ─── DB update helpers ────────────────────────────────────────────────────────

async function appendConversation(
  convId: string,
  direction: 'Sent' | 'Received',
  text: string,
): Promise<void> {
  await supabase.rpc('cold_sms_append_conversation', {
    p_conversation_id: convId,
    p_is_first: false,
    p_direction: direction,
    p_text: text,
  });
}

async function upsertAnalytics(messagesSent: number, replies: number, interested: number): Promise<void> {
  const today = new Date().toISOString().split('T')[0];
  await supabase.rpc('cold_sms_upsert_analytics', {
    p_date: today,
    p_messages_sent: messagesSent,
    p_replies: replies,
    p_interested: interested,
  });
}

async function insertMessageRow(
  leadId: string,
  convId: string,
  text: string,
  telnyxId: string,
): Promise<void> {
  await supabase.rpc('cold_sms_insert_message', {
    p_lead_id: leadId,
    p_conversation_id: convId,
    p_last_text: text,
    p_full_text: text,
    p_telnyx_id: telnyxId,
  });
}

async function updateReplyFields(leadId: string, replyText: string): Promise<void> {
  await supabase.rpc('cold_sms_update_reply_fields', {
    p_lead_id: leadId,
    p_reply_text: replyText,
  });
}

// ─── Post-branch common actions ───────────────────────────────────────────────

async function runPostBranchActions(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  replyText: string,
  replyTelnyxId: string,
  interestedCount: number,
  extraLeadUpdates?: Record<string, unknown>,
): Promise<void> {
  // 1. Update reply fields on lead
  try {
    await updateReplyFields(lead.id, inboundText);
  } catch (err) {
    logger.error('cold runPostBranchActions: updateReplyFields failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 2. Extra lead updates (e.g. status changes)
  if (extraLeadUpdates) {
    try {
      await supabase.from('leads').update(extraLeadUpdates).eq('id', lead.id);
    } catch (err) {
      logger.error('cold runPostBranchActions: leads update failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  // 3. Append received message to conversation
  try {
    await appendConversation(convId, 'Received', inboundText);
  } catch (err) {
    logger.error('cold runPostBranchActions: appendConversation (received) failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 4. Append sent reply to conversation
  if (replyText) {
    try {
      await appendConversation(convId, 'Sent', replyText);
    } catch (err) {
      logger.error('cold runPostBranchActions: appendConversation (sent) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  // 5. Analytics: 1 reply received + N messages sent + interested
  try {
    await upsertAnalytics(replyText ? 1 : 0, 1, interestedCount);
  } catch (err) {
    logger.error('cold runPostBranchActions: upsertAnalytics failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 6. Insert message rows
  try {
    await insertMessageRow(lead.id, convId, inboundText, '');
    if (replyText) {
      await insertMessageRow(lead.id, convId, replyText, replyTelnyxId);
    }
  } catch (err) {
    logger.error('cold runPostBranchActions: insertMessageRow failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 7. HubSpot: log inbound SMS + update contact
  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: inboundText,
        direction: 'INBOUND',
      });
    } catch (err) {
      logger.error('cold runPostBranchActions: logSmsActivity failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  // 8. Activate cold chatback follow-up so we follow up if they go quiet
  if (replyText) {
    try {
      await supabase.rpc('cold_sms_set_chatback_followup_active', { p_lead_id: lead.id });
    } catch (err) {
      logger.error('cold runPostBranchActions: set_chatback_followup_active failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  }
}

// ─── Branch: appointment ──────────────────────────────────────────────────────

async function handleAppointmentBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const conversationContext = `Lead said: ${inboundText}\nAI replied: ${aiResult.responses.message_1}`;
  const datetimeStr = await extractAppointmentDatetime(conversationContext);

  if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
    const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
    const linkMsg =
      `You can choose a time that suits you here:\n` +
      `${bookingLink}\n\nTakes 30 seconds. Looking forward to connecting!`;

    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'booking_link_sent',
      channel: 'sms',
      direction: 'outbound',
      tonality: 'appointment',
      messageText: linkMsg,
    });

    let telnyxId = '';
    try {
      const result = await sendColdSms(lead.phone ?? '', linkMsg);
      telnyxId = result.telnyxMessageId;
    } catch (err) {
      logger.error('cold appointment: sendColdSms (booking link) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    await runPostBranchActions(lead, convId, inboundText, linkMsg, telnyxId, 1);
    return;
  }

  const { formattedTime, standardTime, utcTimestampMs } = parseAppointmentTime(datetimeStr);
  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ');

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'booking_attempt',
    channel: 'sms',
    tonality: 'appointment',
    httpMethod: 'POST',
    httpEndpoint: 'https://api.cal.com/v2/bookings',
    httpRequestBody: { email: lead.email, firstName, lastName, formattedTime },
    metadata: { formattedTime },
  });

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
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'booking_success',
      channel: 'sms',
      tonality: 'appointment',
      status: 'success',
      metadata: { formattedTime, meetingLink: bookingResult.meetingLink },
    });
    const meetingLink = bookingResult.meetingLink ?? '';
    const calendarEventId = bookingResult.uid ?? '';
    const meetingId = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';

    const confirmationMsg = await generateBookingConfirmationMessage(
      conversationContext,
      formattedTime,
      'sms',
    );

    let telnyxId = '';
    try {
      const result = await sendColdSms(lead.phone ?? '', confirmationMsg);
      telnyxId = result.telnyxMessageId;
    } catch (err) {
      logger.error('cold appointment: sendColdSms (confirmation) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    await notifyOwnerAppointmentBooked(
      lead.contact_name,
      lead.email,
      lead.phone,
      lead.company_name,
      formattedTime,
      'sms',
    );

    await triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: standardTime,
      phoneNumber: lead.phone ?? '',
      firstName,
      lastName,
      hubspotMeetingId: meetingId,
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    });

    await runPostBranchActions(lead, convId, inboundText, confirmationMsg, telnyxId, 1, {
      status: 'Appointment Booked, SMS',
      outreach_status: 'paused_appointment_booked',
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: standardTime,
      hubspot_meeting_link: meetingLink,
      hubspot_meeting_calendar_event_id: calendarEventId,
      cal_com_booking_uid: calendarEventId,
      hubspot_meeting_id: meetingId,
      appointment_noshow_followup_sequence_active: false,
    });

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          appointment_date_and_time: formattedTime,
          custom_meeting_link: meetingLink,
          outbound_contact_status: 'Appointment Booked',
        });
      } catch (err) {
        logger.error('cold appointment: HubSpot meeting update failed', {
          leadId: lead.id,
          error: getErrorMessage(err),
        });
      }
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
  } else {
    const errorDetails = bookingResult.error ?? 'unknown';
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'booking_failed',
      channel: 'sms',
      tonality: 'appointment',
      status: 'failed',
      errorMessage: errorDetails,
      metadata: { formattedTime },
    });

    const errorMsg = await generateBookingErrorMessage(conversationContext, 'sms');

    let telnyxId = '';
    try {
      const result = await sendColdSms(lead.phone ?? '', errorMsg);
      telnyxId = result.telnyxMessageId;
    } catch (err) {
      logger.error('cold appointment: sendColdSms (error msg) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    await notifyAppointmentBookingFailed(
      lead.contact_name,
      lead.email,
      lead.phone,
      lead.company_name,
      formattedTime,
      'sms',
      errorDetails,
    );

    await runPostBranchActions(lead, convId, inboundText, errorMsg, telnyxId, 0, {
      status: 'Appointment Booking Failed, SMS',
      attempted_to_book_appointment_for: formattedTime,
    });
  }
}

// ─── Branch handlers ──────────────────────────────────────────────────────────

async function handleEscalationBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold send_to_owner: sendColdSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }

  await notifyOwnerEscalation(
    'sms',
    lead.contact_name,
    lead.email,
    lead.phone,
    lead.company_name,
    inboundText,
    aiResult.tonality,
  );

  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 0);
}

async function handleNotInterestedBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold not_interested: sendColdSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }

  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 0, {
    cold_sms_status: 'completed',
  });
}

async function handleStopMessagingBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
): Promise<void> {
  // Do NOT send any SMS - opted-out leads must not receive messages
  logger.info('cold stop_messaging: opt-out received', { leadId: lead.id });

  try {
    await supabase.rpc('cold_sms_opt_out_lead', { p_lead_id: lead.id });
  } catch (err) {
    logger.error('cold stop_messaging: opt_out_lead failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // Still log the inbound message
  await runPostBranchActions(lead, convId, inboundText, '', '', 0);

  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Opted Out',
      });
    } catch (err) {
      logger.error('cold stop_messaging: HubSpot update failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }
}

async function handleCallbackRequestedBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold callback_requested: sendColdSms failed', { leadId: lead.id, error: getErrorMessage(err) });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }
  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 1);
}

async function handleInfoRequestedBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold info_requested: sendColdSms failed', { leadId: lead.id, error: getErrorMessage(err) });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }
  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 1);
}

async function handlePositiveBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold positive: sendColdSms failed', { leadId: lead.id, error: getErrorMessage(err) });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }
  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 1);
}

async function handleNeutralBranch(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  let telnyxId = '';
  coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_attempt', channel: 'sms', direction: 'outbound', tonality: aiResult.tonality, messageText: reply });
  try {
    const result = await sendColdSms(lead.phone ?? '', reply);
    telnyxId = result.telnyxMessageId;
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_sent', channel: 'sms', direction: 'outbound', status: 'success', tonality: aiResult.tonality, messageText: reply, metadata: { telnyxMessageId: telnyxId } });
  } catch (err) {
    logger.error('cold neutral: sendColdSms failed', { leadId: lead.id, error: getErrorMessage(err) });
    coldLog({ leadId: lead.id, leadEmail: lead.email, eventType: 'sms_chatback_reply_failed', channel: 'sms', direction: 'outbound', status: 'failed', tonality: aiResult.tonality, messageText: reply, errorMessage: getErrorMessage(err) });
  }
  await runPostBranchActions(lead, convId, inboundText, reply, telnyxId, 0);
}

// ─── Tonality Router ──────────────────────────────────────────────────────────

async function routeByTonality(
  lead: ColdLead,
  convId: string,
  inboundText: string,
  aiResult: ColdSmsAiResult,
): Promise<void> {
  const tonality = aiResult.tonality.toLowerCase().trim();
  logger.info('cold routeByTonality', { leadId: lead.id, tonality });

  switch (tonality) {
    case 'appointment':
      await handleAppointmentBranch(lead, convId, inboundText, aiResult);
      break;
    case 'send_to_owner':
      await handleEscalationBranch(lead, convId, inboundText, aiResult);
      break;
    case 'not_interested':
      await handleNotInterestedBranch(lead, convId, inboundText, aiResult);
      break;
    case 'stop_messaging':
      await handleStopMessagingBranch(lead, convId, inboundText);
      break;
    case 'callback_requested':
      await handleCallbackRequestedBranch(lead, convId, inboundText, aiResult);
      break;
    case 'info_requested':
      await handleInfoRequestedBranch(lead, convId, inboundText, aiResult);
      break;
    case 'positive':
      await handlePositiveBranch(lead, convId, inboundText, aiResult);
      break;
    default:
      await handleNeutralBranch(lead, convId, inboundText, aiResult);
      break;
  }
}

// ─── Core Processor ───────────────────────────────────────────────────────────

async function processColdInboundSms(
  fromNumber: string,
  inboundText: string,
): Promise<void> {
  const lead = await findColdLeadByPhone(fromNumber);
  if (!lead) {
    logger.warn('cold processInboundSms: no cold lead found', { fromNumber });
    return;
  }

  // Opt-out is recorded at any hour. This branch sends nothing back.
  if (isOptOutSms(inboundText)) {
    const { data: stopConvId } = await supabase.rpc('cold_sms_get_or_create_conversation', { p_lead_id: lead.id });
    await handleStopMessagingBranch(lead, (stopConvId as string | null) ?? '', inboundText);
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('processColdInboundSms: lead has future appointment, skipping outreach', {
      leadId: lead.id,
      appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'sms_inbound_received',
    channel: 'sms',
    direction: 'inbound',
    messageText: inboundText,
    metadata: { fromNumber },
  });

  // HubSpot: set outbound_campaign on any cold lead that engages via SMS
  if (lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, {
      outbound_campaign: 'Outbound Cold Call Campaign',
    }).catch((err: unknown) => {
      logger.warn('processColdInboundSms: HubSpot outbound_campaign update failed', {
        leadId: lead.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // Lead replied - deactivate any pending chatback follow-up cadence
  try {
    await supabase.rpc('cold_sms_deactivate_chatback_followup', { p_lead_id: lead.id });
  } catch (err) {
    logger.error('processColdInboundSms: deactivate_chatback_followup failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
  }

  // Get or create conversation
  const { data: convIdData, error: convErr } = await supabase.rpc(
    'cold_sms_get_or_create_conversation',
    { p_lead_id: lead.id },
  );
  if (convErr || !convIdData) {
    logger.error('cold processInboundSms: failed to get/create conversation', {
      leadId: lead.id,
      error: convErr?.message,
    });
    return;
  }
  const convId = convIdData as string;

  // Fetch conversation history for AI context
  const conversationHistory = await getConversationHistory(convId);

  // Get AI result
  let aiResult: ColdSmsAiResult;
  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'ai_request_attempt',
    channel: 'sms',
    metadata: { inboundText, hasConversationHistory: !!conversationHistory },
  });
  try {
    aiResult = await handleColdSmsReply(
      {
        leadId: lead.id,
        contactName: lead.contact_name,
        companyName: lead.company_name,
        email: lead.email,
        conversationHistory,
      },
      inboundText,
    );
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'ai_response_received',
      channel: 'sms',
      status: 'success',
      tonality: aiResult.tonality,
      aiResponseRaw: aiResult.responses.message_1,
    });
  } catch (err) {
    logger.error('cold processInboundSms: handleColdSmsReply failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'ai_request_failed',
      channel: 'sms',
      status: 'failed',
      errorMessage: getErrorMessage(err),
    });
    return;
  }

  // Route by tonality - gated to the outreach window
  if (aiResult.tonality?.toLowerCase().trim() !== 'stop_messaging' && !isWithinSmsWindow()) {
    logger.info('cold processColdInboundSms: outside outreach window - skipping AI reply', {
      leadId: lead.id, businessTime: localTimeLabel(),
    });
    return;
  }
  try {
    await routeByTonality(lead, convId, inboundText, aiResult);
  } catch (err) {
    logger.error('cold processInboundSms: routeByTonality failed', {
      leadId: lead.id,
      tonality: aiResult.tonality,
      error: getErrorMessage(err),
    });
  }
}

// ─── Webhook Entry Point ──────────────────────────────────────────────────────

export async function handleTelnyxColdWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  // Respond immediately - Telnyx requires fast acknowledgement
  res.status(200).json({ received: true });

  const eventType: string = req.body?.data?.event_type ?? '';

  if (eventType !== 'message.received') {
    logger.debug('handleTelnyxColdWebhook: ignoring non-inbound event', { eventType });
    return;
  }

  const fromNumber: string | undefined = req.body?.data?.payload?.from?.phone_number;
  if (!fromNumber) {
    logger.debug('handleTelnyxColdWebhook: no from_number in payload');
    return;
  }

  const inboundText: string = req.body?.data?.payload?.text ?? '';
  if (!inboundText) {
    logger.debug('handleTelnyxColdWebhook: empty message body', { fromNumber });
    return;
  }

  try {
    await processColdInboundSms(fromNumber, inboundText);
  } catch (error: unknown) {
    logger.error('handleTelnyxColdWebhook: unhandled error', {
      fromNumber,
      error: getErrorMessage(error),
    });
  }
}
