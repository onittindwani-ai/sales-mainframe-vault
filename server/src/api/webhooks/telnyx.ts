import axios from 'axios';
import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { updateLeadAfterSmsReply } from '../../db/leads';
import type { Lead } from '../../db/leads';
import { handleSmsReply } from '../../services/conversations';
import type { SmsAiResult } from '../../services/conversations';
import { sendSms } from '../../services/sms';
import { logSmsActivity, updateContactProperties, getContactByEmail, getContactByPhone } from '../../services/hubspot';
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
  setNoshowChatbackActive,
  deactivateNoshowChatback,
} from '../../services/noshow-chatback-tracker';
import {
  notifyOwnerAppointmentBooked,
  notifyOwnerEscalation,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { isWithinSmsWindow, localTimeLabel } from '../../utils/sms-window';
import { logger } from '../../utils/logger';
import { isOptOutSms } from '../../utils/opt-out';

const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';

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


// ─── Lead Lookup with Retry ───────────────────────────────────────────────────

async function findLeadByPhone(fromNumber: string): Promise<Lead | null> {
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
    const { data, error } = await supabase
      .from('leads')
      .select(
        'id, contact_name, email, phone, company_name, location, hubspotContactSummary, exactLocationToUseForSms, hubspot_contact_vid, outreach_plan, next_outreach_json, next_outreach_at, outreach_status, mql_current_step, last_sms_sent, sms_messages_sent, leadlist_used, hubspot_contact_url, instantly_lead_id, website, personal_phone_number, first_call_or_second, mqlLeadNewOrExisting, status, voice_used, first_call_sent_or_not, first_call_sent_at, all_calls_sent_timestamps, last_called_at, call_summary, followup_call_human_pickup_detected, followup_lock, appointment_booked_for, appointment_booked_for_hubspot_tz, hubspot_meeting_link, appointment_noshow_followup_sequence_active, followup_attempt_count, email_replied_to, replied_to_emails_count, last_reply_from_lead, sms_replied_to_or_not, last_sms_reply_received_text, last_message_replied_to, error_details, booking_link_sent, booking_link_channel',
      )
      .eq('phone', fromNumber)
      .single();

    if (!error && data) {
      const lead = data as Lead;
      // If hubspot_contact_vid is missing, try to resolve it
      if (!lead.hubspot_contact_vid) {
        try {
          if (lead.email) {
            const contact = await getContactByEmail(lead.email);
            if (contact?.id) lead.hubspot_contact_vid = contact.id;
          }
          if (!lead.hubspot_contact_vid && lead.phone) {
            const contact = await getContactByPhone(lead.phone);
            if (contact?.id) lead.hubspot_contact_vid = contact.id;
          }
        } catch {
          // non-fatal: continue without VID
        }
      }
      return lead;
    }

    logger.warn('findLeadByPhone: attempt failed', {
      fromNumber,
      attempt,
      error: error?.message,
    });

    if (attempt < RETRY_ATTEMPTS) {
      await sleep(RETRY_DELAY_MS);
    }
  }

  logger.error('findLeadByPhone: all attempts exhausted', { fromNumber });
  return null;
}

// ─── Instantly Unsubscribe ────────────────────────────────────────────────────

async function pauseLeadInInstantly(instantlyLeadId: string | null): Promise<void> {
  if (!instantlyLeadId) return;
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) {
    logger.warn('pauseLeadInInstantly: missing INSTANTLY_API_KEY');
    return;
  }
  try {
    await axios.patch(
      `https://api.instantly.ai/api/v2/leads/${instantlyLeadId}`,
      { pl_status: 2 },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      },
    );
    logger.debug('pauseLeadInInstantly: success', { instantlyLeadId });
  } catch (err: unknown) {
    logger.error('pauseLeadInInstantly failed', {
      instantlyLeadId,
      error: getErrorMessage(err),
    });
  }
}

// ─── Post-Branch Common Actions ───────────────────────────────────────────────

async function runPostBranchActions(
  lead: Lead,
  inboundMessage: string,
  replySent: string,
  hubspotContactStatus: string,
  extraLeadUpdates?: Record<string, unknown>,
  skipChatbackActivation?: boolean,
): Promise<void> {
  const today = new Date().toISOString().split('T')[0] as string;

  // 1. RPC: update lead after sms reply
  try {
    await updateLeadAfterSmsReply(lead.id, inboundMessage, replySent);
  } catch (err: unknown) {
    logger.error('runPostBranchActions: updateLeadAfterSmsReply failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 2. Direct leads table update
  try {
    const baseUpdate: Record<string, unknown> = {
      sms_replied_to_or_not: true,
      last_sms_reply_received_text: inboundMessage,
    };
    const mergedUpdate = extraLeadUpdates
      ? { ...baseUpdate, ...extraLeadUpdates }
      : baseUpdate;

    await supabase.from('leads').update(mergedUpdate).eq('id', lead.id);
  } catch (err: unknown) {
    logger.error('runPostBranchActions: leads update failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 3. SMS analytics increment
  try {
    await supabase.rpc('increment_sms_analytics', {
      p_date: today,
      p_messages_replied_to: 1,
    });
  } catch (err: unknown) {
    logger.error('runPostBranchActions: increment_sms_analytics failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  // 4. Append to conversation thread
  try {
    await supabase.rpc('mql_append_sms_message', {
      p_lead_id: lead.id,
      p_message_text: inboundMessage,
      p_direction: 'received',
    });
    await supabase.rpc('mql_append_sms_message', {
      p_lead_id: lead.id,
      p_message_text: replySent,
      p_direction: 'sent',
    });
  } catch (err: unknown) {
    logger.error('runPostBranchActions: mql_append_sms_message failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  if (lead.hubspot_contact_vid) {
    // 5. HubSpot: log inbound SMS activity
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: inboundMessage,
        direction: 'INBOUND',
      });
    } catch (err: unknown) {
      logger.error('runPostBranchActions: logSmsActivity failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    // 6. HubSpot: update contact properties
    try {
      const businessTime = new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE });
      const smsHistoryEntry = `[${businessTime}]\nLead: ${inboundMessage}\nUs: ${replySent}`;
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: hubspotContactStatus,
        sms_replied_to_or_not: 'true',
        last_sms_reply_received_text: inboundMessage,
        all_sms_history: smsHistoryEntry,
      });
    } catch (err: unknown) {
      logger.error('runPostBranchActions: updateContactProperties failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  // 7. Activate chatback follow-up cadence so we follow up if they go quiet
  if (!skipChatbackActivation) {
    try {
      await setChatbackFollowupActive(lead.id, 'sms');
    } catch (err: unknown) {
      logger.error('runPostBranchActions: setChatbackFollowupActive failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }
}

// ─── Tonality Branch Handlers ─────────────────────────────────────────────────

async function handleAppointmentBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  // 1. Build conversation context for extraction
  const conversationContext = `Lead said: ${inboundMessage}\nAI replied: ${aiResult.responses.message_1}`;

  // 2. Extract appointment datetime
  const datetimeStr = await extractAppointmentDatetime(conversationContext);

  // 3. If no datetime found - send AI reply as-is; do NOT mark as booked
  if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
    // No specific time given - send booking link so they can self-schedule
    const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
    const linkMsg =
      `You can choose a time that suits you here:\n` +
      `${bookingLink}\n\nTakes 30 seconds. Looking forward to connecting!`;
    try {
      await sendSms(lead, linkMsg);
    } catch (err: unknown) {
      logger.error('handleAppointmentBranch: sendSms (booking link) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    await setBookingLinkSent(lead.id, 'sms');

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Booking Link Sent',
        });
      } catch { /* non-fatal */ }
    }

    logger.info('handleAppointmentBranch: no datetime, sent booking link via SMS', { leadId: lead.id });
    await runPostBranchActions(lead, inboundMessage, linkMsg, 'Booking Link Sent', undefined, true);
    return;
  }

  // 4. Parse datetime into formatted strings
  const { formattedTime, standardTime, utcTimestampMs, localIsoTime: businessIsoTime } = parseAppointmentTime(datetimeStr);

  // 5. Build name from lead data
  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ');

  // 6. Book via cal.com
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

    // 7a. Get HubSpot meeting ID
    const meetingId = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';

    // 7b. Generate confirmation SMS
    const confirmationMsg = await generateBookingConfirmationMessage(
      conversationContext,
      formattedTime,
      'sms',
    );

    // 7c. Send confirmation SMS
    try {
      await sendSms(lead, confirmationMsg);
    } catch (err: unknown) {
      logger.error('handleAppointmentBranch: sendSms (confirmation) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    // 7d. Notify the owner
    await notifyOwnerAppointmentBooked(
      lead.contact_name,
      lead.email,
      lead.phone,
      lead.company_name,
      formattedTime,
      'sms',
    );

    // 7e. Trigger attendance management
    await triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: standardTime,
      appointmentAtLocal: businessIsoTime,
      phoneNumber: lead.phone ?? '',
      firstName,
      lastName,
      hubspotMeetingId: meetingId,
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    });

    // 7f. Run post-branch actions with success lead updates
    await runPostBranchActions(
      lead,
      inboundMessage,
      confirmationMsg,
      'Appointment Booked, SMS',
      {
        status: 'Appointment Booked, SMS',
        outreach_status: 'paused_appointment_booked',
        appointment_booked_for: formattedTime,
        appointment_booked_for_hubspot_tz: standardTime,
        hubspot_meeting_link: meetingLink,
        hubspot_meeting_calendar_event_id: calendarEventId,
        cal_com_booking_uid: calendarEventId,
        hubspot_meeting_id: meetingId,
        appointment_noshow_followup_sequence_active: false,
      },
      true,
    );

    // 7g. Update HubSpot with meeting details
    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          appointment_date_and_time: formattedTime,
          custom_meeting_link: meetingLink,
          outbound_contact_status: 'Appointment Booked',
        });
      } catch (hsErr: unknown) {
        logger.error('handleAppointmentBranch: HubSpot meeting details update failed', {
          leadId: lead.id,
          error: getErrorMessage(hsErr),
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

    logger.info('handleAppointmentBranch: appointment booked successfully', {
      leadId: lead.id,
      formattedTime,
      meetingLink,
    });
  } else {
    // 8. Booking failed
    const errorDetails = bookingResult.error ?? 'unknown';
    const errorJson = JSON.stringify({ error: errorDetails });

    // 8a. Generate apologetic SMS
    const errorMsg = await generateBookingErrorMessage(conversationContext, 'sms');

    // 8b. Send apologetic SMS
    try {
      await sendSms(lead, errorMsg);
    } catch (err: unknown) {
      logger.error('handleAppointmentBranch: sendSms (error msg) failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    // 8c. Notify error
    await notifyAppointmentBookingFailed(
      lead.contact_name,
      lead.email,
      lead.phone,
      lead.company_name,
      formattedTime,
      'sms',
      errorDetails,
    );

    // 8d. Run post-branch actions with failure lead updates
    await runPostBranchActions(
      lead,
      inboundMessage,
      errorMsg,
      'Appointment Booking Failed, SMS',
      {
        status: 'Appointment Booking Failed, SMS',
        attempted_to_book_appointment_for: formattedTime,
        hubspot_appointment_booking_failed_error_details: errorJson,
      },
      true,
    );

    // 8e. Update HubSpot status
    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booking Failed',
        });
      } catch (hsErr: unknown) {
        logger.error('handleAppointmentBranch: HubSpot failure status update failed', {
          leadId: lead.id,
          error: getErrorMessage(hsErr),
        });
      }
    }

    logger.warn('handleAppointmentBranch: appointment booking failed', {
      leadId: lead.id,
      formattedTime,
      error: errorDetails,
    });
  }
}

async function handleEscalationBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;

  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handleEscalationBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  await notifyOwnerEscalation(
    'sms',
    lead.contact_name,
    lead.email,
    lead.phone,
    lead.company_name,
    inboundMessage,
    aiResult.tonality,
  );

  await runPostBranchActions(lead, inboundMessage, reply, 'Escalated to Owner');
}

async function handleNotInterestedBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;

  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handleNotInterestedBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  await runPostBranchActions(lead, inboundMessage, reply, 'Not Interested', {
    outreach_status: 'completed',
  }, true);
}

async function handleStopMessagingBranch(
  lead: Lead,
  inboundMessage: string,
): Promise<void> {
  // Do NOT send any SMS back - opted-out leads must not receive messages
  logger.info('handleStopMessagingBranch: opt-out received', { leadId: lead.id });

  await pauseLeadInInstantly(lead.instantly_lead_id ?? null);

  try {
    await supabase
      .from('leads')
      .update({
        outreach_status: 'completed',
        sms_replied_to_or_not: true,
        last_sms_reply_received_text: inboundMessage,
      })
      .eq('id', lead.id);
  } catch (err: unknown) {
    logger.error('handleStopMessagingBranch: leads update failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  try {
    await supabase.rpc('mql_append_sms_message', {
      p_lead_id: lead.id,
      p_message_text: inboundMessage,
      p_direction: 'received',
    });
  } catch (err: unknown) {
    logger.error('handleStopMessagingBranch: mql_append_sms_message failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }

  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: inboundMessage,
        direction: 'INBOUND',
      });
    } catch (err: unknown) {
      logger.error('handleStopMessagingBranch: logSmsActivity failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }

    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Opted Out',
        sms_replied_to_or_not: 'true',
        last_sms_reply_received_text: inboundMessage,
      });
    } catch (err: unknown) {
      logger.error('handleStopMessagingBranch: updateContactProperties failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }
}

async function handleCallbackRequestedBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handleCallbackRequestedBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }
  await runPostBranchActions(lead, inboundMessage, reply, 'Callback Requested', {
    followup_callback_requested_at: new Date().toISOString(),
  });
}

async function handleInfoRequestedBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handleInfoRequestedBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }
  await runPostBranchActions(lead, inboundMessage, reply, 'Info Requested');
}

async function handlePositiveBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handlePositiveBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }
  await runPostBranchActions(lead, inboundMessage, reply, 'Positive Response');
}

async function handleNeutralBranch(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const reply = aiResult.responses.message_1;
  try {
    await sendSms(lead, reply);
  } catch (err: unknown) {
    logger.error('handleNeutralBranch: sendSms failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  }
  await runPostBranchActions(lead, inboundMessage, reply, 'Replied to SMS');
}

// ─── Tonality Router ──────────────────────────────────────────────────────────

async function routeByTonality(
  lead: Lead,
  inboundMessage: string,
  aiResult: SmsAiResult,
): Promise<void> {
  const tonality = aiResult.tonality.toLowerCase().trim();

  logger.info('routeByTonality', { leadId: lead.id, tonality });

  switch (tonality) {
    case 'appointment':
      await handleAppointmentBranch(lead, inboundMessage, aiResult);
      break;
    case 'send_to_owner':
      await handleEscalationBranch(lead, inboundMessage, aiResult);
      break;
    case 'not_interested':
      await handleNotInterestedBranch(lead, inboundMessage, aiResult);
      break;
    case 'stop_messaging':
      await handleStopMessagingBranch(lead, inboundMessage);
      break;
    case 'callback_requested':
      await handleCallbackRequestedBranch(lead, inboundMessage, aiResult);
      break;
    case 'info_requested':
      await handleInfoRequestedBranch(lead, inboundMessage, aiResult);
      break;
    case 'positive':
      await handlePositiveBranch(lead, inboundMessage, aiResult);
      break;
    default:
      // neutral and any unrecognised tonality
      await handleNeutralBranch(lead, inboundMessage, aiResult);
      break;
  }
}

// ─── Core Processor ───────────────────────────────────────────────────────────

async function processInboundSms(
  fromNumber: string,
  inboundMessage: string,
): Promise<void> {
  // 1. Find lead (with retry)
  const lead = await findLeadByPhone(fromNumber);
  if (!lead) {
    logger.warn('processInboundSms: no lead found after retries', { fromNumber });
    return;
  }

  // Deactivate chatback follow-ups - lead has replied, cadence no longer needed
  await deactivateChatbackFollowup(lead.id).catch((err: unknown) => {
    logger.error('processInboundSms: deactivateChatbackFollowup failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
  });

  // Deactivate noshow chatback cadence if one was running - lead has now replied
  if (lead.appointment_noshow_followup_sequence_active) {
    await deactivateNoshowChatback(lead.id).catch((err: unknown) => {
      logger.error('processInboundSms: deactivateNoshowChatback failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    });
  }

  // Deactivate booking follow-ups if lead replies while a booking link is pending
  if (lead.booking_link_sent) {
    await deactivateBookingFollowUps(lead.id).catch((err: unknown) => {
      logger.error('processInboundSms: deactivateBookingFollowUps failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    });
  }

  // Opt-out is recorded at any hour. This branch sends nothing back.
  if (isOptOutSms(inboundMessage)) {
    await handleStopMessagingBranch(lead, inboundMessage);
    return;
  }

  // Skip AI reply if lead has a confirmed future appointment
  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('processInboundSms: lead has future appointment, skipping AI reply', {
      leadId: lead.id, appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  // 2. Get AI result
  let aiResult: SmsAiResult;
  try {
    aiResult = await handleSmsReply(lead, inboundMessage);
  } catch (err: unknown) {
    logger.error('processInboundSms: handleSmsReply failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
    });
    return;
  }

  // 3. Route by tonality (8-branch handler) - gated to the outreach window
  const isStop = aiResult.tonality?.toLowerCase().trim() === 'stop_messaging';
  if (!isStop && !isWithinSmsWindow()) {
    logger.info('processInboundSms: outside outreach window - skipping AI reply', {
      leadId: lead.id, businessTime: localTimeLabel(),
    });
    return;
  }
  try {
    await routeByTonality(lead, inboundMessage, aiResult);
    // Start noshow chatback cadence after AI reply is sent to a noshow lead
    if (!isStop && lead.appointment_noshow_followup_sequence_active) {
      await setNoshowChatbackActive(lead.id).catch((err: unknown) => {
        logger.error('processInboundSms: setNoshowChatbackActive failed', {
          leadId: lead.id,
          error: getErrorMessage(err),
        });
      });
    }
  } catch (err: unknown) {
    logger.error('processInboundSms: routeByTonality failed', {
      leadId: lead.id,
      tonality: aiResult.tonality,
      error: getErrorMessage(err),
    });
  }

  // Cross-channel pause: any SMS reply stops scheduled outreach + Instantly email drip
  // Use neq guard so a booking that set 'paused_appointment_booked' is not overwritten
  void pauseLeadInInstantly(lead.instantly_lead_id ?? null);
  try {
    await supabase.from('leads').update({ outreach_status: 'completed' }).eq('id', lead.id).neq('outreach_status', 'paused_appointment_booked');
  } catch (err: unknown) {
    logger.error('processInboundSms: cross-channel outreach_status update failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
  }
}

// ─── Webhook Entry Point ──────────────────────────────────────────────────────

export async function handleTelnyxWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  // Always return 200 immediately - Telnyx requires fast acknowledgement
  res.status(200).json({ received: true });

  const eventType: string = req.body?.data?.event_type ?? '';

  // Only process inbound messages - ignore delivery receipts and other events
  if (eventType !== 'message.received') {
    logger.debug('handleTelnyxWebhook: ignoring non-inbound event', { eventType });
    return;
  }

  const fromNumber: string | undefined =
    req.body?.data?.payload?.from?.phone_number;

  if (!fromNumber) {
    logger.debug('handleTelnyxWebhook: no from_number in payload');
    return;
  }

  const inboundMessage: string = req.body?.data?.payload?.text ?? '';

  if (!inboundMessage) {
    logger.debug('handleTelnyxWebhook: empty message body', { fromNumber });
    return;
  }

  try {
    await processInboundSms(fromNumber, inboundMessage);
  } catch (error: unknown) {
    logger.error('handleTelnyxWebhook: unhandled error', {
      fromNumber,
      error: getErrorMessage(error),
    });
  }
}
