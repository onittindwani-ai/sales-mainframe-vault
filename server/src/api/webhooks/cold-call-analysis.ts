import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { logCallActivity, updateContactProperties, getContactByEmail } from '../../services/hubspot';
import {
  triggerAttendanceManagement,
  getHubSpotMeetingId,
  parseAppointmentTime,
} from '../../services/appointment-booking';
import { bookViaCalCom, formatAppointmentTimeLocal } from '../../services/cal-com';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import { sendNotification } from '../../services/notifications';
import {
  classifyHumanOrVoicemail,
  classifyColdCallOutcome,
  extractColdCallAppointmentDatetime,
  extractColdCallNameAndEmail,
  generateColdCallSummary,
  extractCallbackFollowupTime,
} from '../../services/cold-call-ai';
import { logger } from '../../utils/logger';

const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';
const REP_NAME = process.env.REP_NAME || 'Ava';
const CALL_COST_CENTS_PER_MINUTE = Number(process.env.CALL_COST_CENTS_PER_MINUTE || '10');

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface LeadRow {
  id: string;
  phone: string | null;
  email: string | null;
  hubspot_contact_vid: string | null;
  company_name: string | null;
  contact_name: string | null;
  first_call_sent_or_not: boolean | null;
  first_call_sent_at: string | null;
  all_calls_sent_timestamps: unknown[] | null;
  website: string | null;
  appointment_booked_for: string | null;
  hubspot_meeting_id: string | null;
}

interface ProcessContext {
  leadRowId: string;
  leadRow: LeadRow;
  callId: string;
  callsDataId: string | null;
  transcript: string;
  recordingUrl: string;
  rawBodyStr: string;
  companyName: string;
  email: string;
  leadPhone: string;
  firstCallOrSecond: string;
  hubspotVid: string | null;
  durationSeconds: number;
}

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function randomStr12(): string {
  return Math.random().toString(36).substring(2, 14).padEnd(12, '0');
}

// ─────────────────────────────────────────────────────────────────────────────
// Recording: fetch from Ultravox + upload to Supabase Storage
// ─────────────────────────────────────────────────────────────────────────────

async function fetchUltravoxRecordingUrl(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    // The /recording endpoint returns a 302 redirect to the signed GCS URL
    const response = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/recording`,
      {
        headers: { 'X-API-Key': apiKey },
        timeout: 10000,
        maxRedirects: 0,
        validateStatus: (s) => s === 302 || (s >= 200 && s < 300),
      },
    );
    const location = response.headers['location'] as string | undefined;
    return location ?? '';
  } catch (err: unknown) {
    logger.warn('[cold-call-analysis] recording URL fetch failed', { callId, error: getErrorMessage(err) });
    return '';
  }
}

async function fetchUltravoxTranscript(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    const response = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/messages`,
      { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
    );
    const results: unknown[] = (response.data as Record<string, unknown>)?.['results'] as unknown[] ?? [];
    if (!Array.isArray(results)) return '';

    interface Line { role: string; text: string; }
    const lines: Line[] = results
      .map((m: unknown): Line | null => {
        if (typeof m !== 'object' || m === null) return null;
        const msg = m as Record<string, unknown>;
        const rawRole = String(msg['role'] ?? '');
        let role: string;
        if (rawRole.toUpperCase().includes('USER')) role = 'user';
        else if (rawRole.toUpperCase().includes('AGENT')) role = 'agent';
        else role = rawRole || 'unknown';
        const text = String(msg['text'] ?? msg['content'] ?? '').trim();
        return text ? { role, text } : null;
      })
      .filter((l): l is Line => l !== null);

    const merged: Line[] = [];
    for (const line of lines) {
      if (merged.length > 0 && merged[merged.length - 1].role === line.role) {
        const last = merged[merged.length - 1];
        merged[merged.length - 1] = { role: last.role, text: `${last.text} ${line.text}` };
      } else {
        merged.push({ ...line });
      }
    }
    return merged.map(l => `${l.role}: ${l.text}`).join('\n');
  } catch (err: unknown) {
    logger.warn('[cold-call-analysis] transcript fetch failed', { callId, error: getErrorMessage(err) });
    return '';
  }
}

async function uploadRecordingToStorage(
  recordingUrl: string,
  companyName: string,
  callNumber: string,
): Promise<string> {
  if (!recordingUrl) return '';
  try {
    const sanitized = (companyName || 'unknown').replace(/[^a-zA-Z0-9\s-]/g, '').trim().slice(0, 50);
    const filename = `${sanitized} - call ${callNumber} rs ${randomStr12()}.mp3`;

    const downloadResp = await axios.get<ArrayBuffer>(recordingUrl, {
      responseType: 'arraybuffer',
      timeout: 60000,
    });
    const buffer = Buffer.from(downloadResp.data);

    const { error: uploadError } = await supabase.storage
      .from('call recordings')
      .upload(filename, buffer, { contentType: 'audio/mpeg', upsert: false });

    if (uploadError) {
      logger.warn('[cold-call-analysis] storage upload failed', { error: getErrorMessage(uploadError) });
      return recordingUrl;
    }
    const { data: urlData } = supabase.storage.from('call recordings').getPublicUrl(filename);
    return urlData.publicUrl ?? recordingUrl;
  } catch (err: unknown) {
    logger.warn('[cold-call-analysis] uploadRecordingToStorage failed', { error: getErrorMessage(err) });
    return recordingUrl;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Common lead fields update (always run after outcome handler)
// ─────────────────────────────────────────────────────────────────────────────

async function updateCommonLeadFields(ctx: ProcessContext): Promise<void> {
  try {
    const now = new Date().toISOString();
    const isFirstCall = ctx.firstCallOrSecond === '1';

    const existingTimestamps = Array.isArray(ctx.leadRow.all_calls_sent_timestamps)
      ? ctx.leadRow.all_calls_sent_timestamps
      : [];
    const allCallsTimestamps = [
      ...existingTimestamps,
      { label: `call_${ctx.firstCallOrSecond}`, timestamp: now },
    ];

    const updateData: Record<string, unknown> = {
      voice_used: REP_NAME,
      last_called_at: new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE }),
      followup_lock: false,
      all_calls_sent_timestamps: allCallsTimestamps,
    };

    if (isFirstCall && !ctx.leadRow.first_call_sent_or_not) {
      updateData['first_call_sent_or_not'] = true;
      updateData['first_call_sent_at'] = now;
    }

    await supabase.from('leads').update(updateData).eq('id', ctx.leadRowId);
  } catch (err: unknown) {
    logger.error('[cold-call-analysis] updateCommonLeadFields failed', { leadRowId: ctx.leadRowId, error: getErrorMessage(err) });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Outcome handlers
// ─────────────────────────────────────────────────────────────────────────────

async function handleNotPickedUp(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Not Picked Up',
      cold_sms_status: 'active',
      cold_sms_next_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'not picked up',
          lead_final_status: 'Not Picked Up',
          followup_call_at: new Date().toISOString(),
          followup_call_human_pickup_detected: false,
          followup_reason: 'not picked up',
        }).eq('id', callsDataId)
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'not_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: not picked up', { leadRowId });
}

async function handleVoicemail(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Voicemail',
      cold_sms_status: 'active',
      cold_sms_next_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'Voicemail',
          lead_final_status: 'Voicemail',
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'Voicemail',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'voicemails' }),
  ]);

  logger.info('[cold-call-analysis] outcome: voicemail', { leadRowId });
}

async function handleInterested(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Interested - Calls',
      appointment_noshow_followup_sequence_active: false,
      followup_call_human_pickup_detected: true,
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'Interested - Calls',
          lead_final_status: 'Interested',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'Interested - Calls',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'interested' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: interested', { leadRowId });
}

async function handleRejected(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Offer Rejected - Calls',
      appointment_noshow_followup_sequence_active: false,
      followup_call_human_pickup_detected: true,
      followup_attempt_count: 5,
      outreach_status: 'completed',
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'Offer Rejected - Calls',
          lead_final_status: 'Offer Rejected',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'Offer Rejected - Calls',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'offer_rejected' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: rejected', { leadRowId });
}

async function handleRequestedCallback(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid, leadRow } = ctx;

  const leadContextJson = JSON.stringify({
    id: leadRow.id,
    company_name: leadRow.company_name,
    email: leadRow.email,
  });

  const followupUtcIso = await extractCallbackFollowupTime(transcript, leadContextJson);

  let callbackDisplay = '';
  if (followupUtcIso) {
    callbackDisplay = new Date(followupUtcIso).toLocaleString('en-US', {
      timeZone: BUSINESS_TIMEZONE,
      month: 'long', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true,
    });
  }
  const statusStr = callbackDisplay
    ? `Requested Callback for ${callbackDisplay}`
    : 'Requested Callback';

  const fallbackFollowup = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await Promise.allSettled([
    supabase.from('leads').update({
      status: statusStr,
      followup_callback_requested_at: new Date().toISOString(),
      last_followup_reason: 'Callback Requested',
      followup_call_human_pickup_detected: true,
      next_followup_at: followupUtcIso ?? fallbackFollowup,
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: statusStr,
          lead_final_status: 'Requested Callback',
          followup_call_at: followupUtcIso ?? null,
          followup_call_human_pickup_detected: false,
          followup_reason: 'requested callback',
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: statusStr,
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'requested_callback' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: requested callback', { leadRowId, statusStr });
}

async function handleEmailInformation(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'More Information Email Sent - Calls',
      appointment_noshow_followup_sequence_active: false,
      followup_call_human_pickup_detected: true,
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'More Information Email Sent - Calls',
          lead_final_status: 'Sent Email With Info',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'More Information Email Sent',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'sent_info_email' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: email information', { leadRowId });
}

async function handleNotRightPerson(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid } = ctx;

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Incorrect Contact Info - Calls',
      appointment_noshow_followup_sequence_active: false,
      followup_call_human_pickup_detected: true,
      followup_attempt_count: 5,
      outreach_status: 'completed',
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'Incorrect Contact Info - Calls',
          lead_final_status: 'Incorrect Contact Info',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'Incorrect Contact Info - Calls',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    supabase.rpc('increment_call_analytics', { p_column_name: 'incorrect_contact_info' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  logger.info('[cold-call-analysis] outcome: not right person', { leadRowId });
}

async function handleBooked(ctx: ProcessContext): Promise<void> {
  const { leadRowId, callsDataId, rawBodyStr, transcript, recordingUrl, hubspotVid, leadRow, companyName, leadPhone } = ctx;

  // Guard: skip re-booking if lead already has a future appointment (booked via in-call tool)
  if (leadRow.appointment_booked_for && new Date(leadRow.appointment_booked_for) > new Date()) {
    logger.info('[cold-call-analysis] lead already has future appointment (booked via in-call tool) - skipping Cal.com booking', {
      leadRowId, appointmentBookedFor: leadRow.appointment_booked_for,
    });
    // Fill in hubspot_meeting_id if the tool's async background task didn't complete
    if (!leadRow.hubspot_meeting_id && hubspotVid) {
      const vidToLookup = hubspotVid;
      void (async () => {
        try {
          const meetingId = await getHubSpotMeetingId(vidToLookup);
          if (meetingId) {
            await supabase.from('leads').update({ hubspot_meeting_id: meetingId }).eq('id', leadRowId);
            logger.info('[cold-call-analysis] hubspot_meeting_id filled in after tool booking', { leadRowId, meetingId });
          }
        } catch (fillErr: unknown) {
          logger.warn('[cold-call-analysis] fill-in getHubSpotMeetingId failed', { leadRowId, error: getErrorMessage(fillErr) });
        }
      })();
    }
    // Still stop all sequences - idempotent, safe to call again
    void stopAllSequencesForAppointment({
      leadId: leadRowId,
      email: leadRow.email ?? null,
      instantlyLeadId: null,
    }).catch(err =>
      logger.warn('[cold-call-analysis] stopAllSequencesForAppointment failed (tool-booked path)', { leadRowId, error: getErrorMessage(err) }),
    );
    // Stamp calls_data with final booking status
    if (callsDataId) {
      try {
        await supabase.from('calls_data').update({
          call_status: 'Appointment Booked - Calls',
          lead_final_status: 'Appointment Booked',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId);
      } catch (cdErr: unknown) {
        logger.error('[cold-call-analysis] calls_data update failed (tool-booked path)', { callsDataId, error: getErrorMessage(cdErr) });
      }
    }
    return;
  }

  const [nameEmailResult, datetimeResult] = await Promise.all([
    extractColdCallNameAndEmail(transcript, leadRow.email ?? ''),
    extractColdCallAppointmentDatetime(transcript),
  ]);

  const firstName = nameEmailResult.first_name || companyName;
  const lastName = nameEmailResult.last_name || '';
  const fullName = nameEmailResult.full_name || companyName;
  const appointmentEmail = nameEmailResult.appointment_email || leadRow.email || '';

  if (!datetimeResult) {
    logger.warn('[cold-call-analysis] BOOKED but could not extract datetime - treating as INTERESTED', { leadRowId });
    await handleInterested(ctx);
    return;
  }

  const { utcTimestampMs, utcIso, formattedTime } = datetimeResult;

  // PRIMARY: booking via cal.com
  let routingResult: { success: boolean; uid?: string; meetingLink?: string; error?: string };
  try {
    routingResult = await bookViaCalCom({
      hubspotVid: hubspotVid,
      firstName,
      lastName,
      email: appointmentEmail,
      phoneNumber: leadPhone,
      startTimeMs: utcTimestampMs,
      companyName: leadRow.company_name ?? companyName,
      leadId: leadRowId,
    });
  } catch (bookErr: unknown) {
    routingResult = { success: false, error: bookErr instanceof Error ? bookErr.message : String(bookErr) };
  }

  if (!routingResult.success) {
    await Promise.allSettled([
      supabase.from('leads').update({
        status: 'Appointment Booking Failed - Calls',
        attempted_to_book_appointment_for: formattedTime,
        hubspot_appointment_booking_failed_error_details: JSON.stringify({
          routingError: routingResult.error,
        }),
      }).eq('id', leadRowId),

      callsDataId
        ? supabase.from('calls_data').update({
            call_status: 'Appointment Booking Failed - Calls',
            lead_final_status: 'Appointment Booking Errored',
          }).eq('id', callsDataId)
        : Promise.resolve(),

      sendNotification(
        `${BUSINESS_NAME}: appointment booking failed`,
        `Lead ID: ${leadRowId}\nCompany: ${companyName}\nAttempted for: ${formattedTime}\nRouting error: ${routingResult.error}`,
      ),

      supabase.rpc('increment_call_analytics', { p_column_name: 'appointment_booking_failed' }),
    ]);

    logger.error('[cold-call-analysis] routing server failed', { leadRowId, error: routingResult.error });
    return;
  }

  const meetingLink = routingResult.meetingLink ?? '';
  const calendarEventId = routingResult.uid ?? '';

  // Get HubSpot meeting ID
  const contactId = hubspotVid ?? '';
  let hubspotMeetingObjectId = '';
  if (contactId) {
    try {
      hubspotMeetingObjectId = await getHubSpotMeetingId(contactId);
    } catch (err: unknown) {
      logger.warn('[cold-call-analysis] could not get HubSpot meeting ID', { error: getErrorMessage(err) });
    }
  }

  // Trigger attendance management
  try {
    await triggerAttendanceManagement({
      leadId: leadRowId,
      appointmentAt: utcIso,
      phoneNumber: leadPhone,
      firstName,
      lastName,
      hubspotMeetingId: hubspotMeetingObjectId,
      hubspotContactId: contactId,
    });
  } catch (err: unknown) {
    logger.warn('[cold-call-analysis] attendance webhook failed', { error: getErrorMessage(err) });
  }

  await Promise.allSettled([
    supabase.from('leads').update({
      status: 'Appointment Booked - Calls',
      outreach_status: 'paused_appointment_booked',
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: new Date(utcIso).toLocaleString('sv-SE', { timeZone: BUSINESS_TIMEZONE }).replace(' ', 'T'),
      hubspot_meeting_link: meetingLink,
      hubspot_meeting_id: hubspotMeetingObjectId,
      hubspot_meeting_calendar_event_id: calendarEventId,
      cal_com_booking_uid: calendarEventId,
      appointment_noshow_followup_sequence_active: false,
      appointment_booked_email_to_send_invites_to: appointmentEmail,
      contact_name: fullName || undefined,
      followup_call_human_pickup_detected: true,
      all_call_data: rawBodyStr,
    }).eq('id', leadRowId),

    callsDataId
      ? supabase.from('calls_data').update({
          call_status: 'Appointment Booked - Calls',
          lead_final_status: 'Appointment Booked',
          followup_call_human_pickup_detected: true,
        }).eq('id', callsDataId)
      : Promise.resolve(),

    hubspotVid
      ? updateContactProperties(hubspotVid, {
          outbound_contact_status: 'Appointment Booked - Calls',
          call_recording_link: recordingUrl,
          call_transcript: transcript,
        })
      : Promise.resolve(),

    sendNotification(
      `${BUSINESS_NAME}: appointment booked from a call`,
      `Company: ${companyName}\nContact: ${fullName}\nPhone: ${leadPhone}\nEmail: ${appointmentEmail}\nAppointment: ${formattedTime}\nMeeting Link: ${meetingLink}\nLead ID: ${leadRowId}`,
    ),

    supabase.rpc('increment_call_analytics', { p_column_name: 'appointments_booked' }),
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_picked_up' }),
  ]);

  void enrollBookedLeadInOnePagerCampaign({
    id: leadRowId,
    email: appointmentEmail || null,
    contact_name: fullName || null,
    company_name: (leadRow?.company_name ?? companyName) || null,
  });

  // Stop all follow-up sequences - appointment confirmed
  await stopAllSequencesForAppointment({
    leadId: leadRowId,
    email: appointmentEmail ?? null,
    instantlyLeadId: null, // cold call leads - no Instantly enrollment
  });

  logger.info('[cold-call-analysis] outcome: booked', { leadRowId, formattedTime, meetingLink });
}

// ─────────────────────────────────────────────────────────────────────────────
// Main processor
// ─────────────────────────────────────────────────────────────────────────────

async function processColdCallAnalysis(rawBody: Record<string, unknown>): Promise<void> {
  // Step 1: Parse payload
  const call = (rawBody['call'] ?? {}) as Record<string, unknown>;
  const requestContext = (call['requestContext'] ?? {}) as Record<string, unknown>;

  const leadRowId = String(requestContext['lead_row_id'] ?? '');
  const conversationsRowId = String(requestContext['conversations_row_id'] ?? '');
  const firstCallOrSecond = String(requestContext['first_call_or_second'] ?? '1');
  const email = String(requestContext['email'] ?? '');
  const companyName = String(requestContext['company_name'] ?? '');
  const callType = String(requestContext['call_type'] ?? 'initial');
  const callId = String(call['callId'] ?? '');
  const clientVersion = String(call['clientVersion'] ?? '');
  const joined = String(call['joined'] ?? '');
  const ended = String(call['ended'] ?? '');
  const testTranscript = String(requestContext['_test_transcript'] ?? '');

  const medium = (call['medium'] ?? {}) as Record<string, unknown>;
  const telnyx = (medium['telnyx'] ?? {}) as Record<string, unknown>;
  const outgoing = (telnyx['outgoing'] ?? {}) as Record<string, unknown>;
  const leadPhone = String(outgoing['to'] ?? requestContext['personal_phone_number'] ?? '');

  const rawBodyStr = JSON.stringify(rawBody, null, 2);

  // Step 2: Filter non-phone events
  if (!clientVersion.includes('phone')) {
    logger.debug('[cold-call-analysis] skipping non-phone clientVersion', { clientVersion, callId });
    return;
  }

  // Step 3: Calculate duration
  let durationSeconds = 0;
  if (joined && ended) {
    durationSeconds = Math.max(0, Math.round((new Date(ended).getTime() - new Date(joined).getTime()) / 1000));
  }

  // Step 4: Validate leadRowId
  if (!leadRowId) {
    logger.error('[cold-call-analysis] missing lead_row_id', { callId });
    return;
  }

  logger.info('[cold-call-analysis] processing', { leadRowId, callId, durationSeconds, callType });

  // Step 5: Fetch lead from DB
  const { data: leadRow, error: leadErr } = await supabase
    .from('leads')
    .select('id, phone, email, hubspot_contact_vid, company_name, contact_name, first_call_sent_or_not, first_call_sent_at, all_calls_sent_timestamps, website, appointment_booked_for, hubspot_meeting_id')
    .eq('id', leadRowId)
    .single();

  if (leadErr || !leadRow) {
    logger.error('[cold-call-analysis] lead not found', { leadRowId, error: leadErr?.message });
    return;
  }

  // Step 6: Fetch transcript
  let transcript = '';
  let callRecordingUrl = '';

  if (conversationsRowId) {
    const { data: convRow } = await supabase
      .from('conversations')
      .select('call_transcript, audio_file_url')
      .eq('id', conversationsRowId)
      .single();
    if (convRow?.call_transcript) transcript = convRow.call_transcript as string;
    if (convRow?.audio_file_url) callRecordingUrl = convRow.audio_file_url as string;
  }

  // Fetch from Ultravox API if not in DB
  if (!transcript && callId) {
    transcript = await fetchUltravoxTranscript(callId);
  }

  // Allow test transcript injection
  if (testTranscript) transcript = testTranscript;

  // Step 7: Fetch & upload recording
  if (!callRecordingUrl && callId) {
    const rawRecordingUrl = await fetchUltravoxRecordingUrl(callId);
    if (rawRecordingUrl) {
      callRecordingUrl = await uploadRecordingToStorage(rawRecordingUrl, companyName, firstCallOrSecond);
    }
  }

  // Step 8: Get HubSpot VID
  let hubspotVid: string | null = leadRow.hubspot_contact_vid ?? null;
  if (!hubspotVid && email) {
    try {
      const contact = await getContactByEmail(email);
      hubspotVid = contact?.id ?? null;
    } catch (err: unknown) {
      logger.warn('[cold-call-analysis] getContactByEmail failed', { email, error: getErrorMessage(err) });
    }
  }

  // Step 9: Early INSERT into calls_data (idempotent - skip if row already exists for this call_id)
  const costCents = Math.floor(durationSeconds / 60) * CALL_COST_CENTS_PER_MINUTE;
  const todayLocal = new Date().toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE });

  let callsDataId: string | null = null;

  if (callId) {
    const { data: existingRow } = await supabase
      .from('calls_data')
      .select('id')
      .eq('call_id', callId)
      .maybeSingle();
    if (existingRow?.id) {
      callsDataId = existingRow.id as string;
      logger.info('[cold-call-analysis] calls_data row already exists, skipping insert', { callId, callsDataId });
    }
  }

  if (!callsDataId) {
    const { data: callsDataRow, error: callsDataInsertErr } = await supabase
      .from('calls_data')
      .insert({
        call_id: callId,
        all_call_data: rawBodyStr,
        lead_id: leadRowId,
        conversation_id: conversationsRowId || null,
        first_call_or_second: parseInt(firstCallOrSecond, 10) || 1,
        call_made_at: new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE }),
        total_duration_seconds: durationSeconds,
        created_at_date: todayLocal,
        cost_to_show_in_cents: String(costCents),
        call_transcript: transcript,
        call_type_normal_or_followup: callType,
        lead_phone_number: leadPhone,
        call_recording_url: callRecordingUrl,
      })
      .select('id')
      .single();

    if (callsDataInsertErr) {
      logger.warn('[cold-call-analysis] calls_data insert error', { callId, error: callsDataInsertErr.message });
    }

    callsDataId = (callsDataRow as Record<string, unknown> | null)?.['id'] as string | null ?? null;

    // Final fallback: insert may have silently failed - fetch by call_id
    if (!callsDataId && callId) {
      const { data: fetchedRow, error: fetchErr } = await supabase
        .from('calls_data')
        .select('id')
        .eq('call_id', callId)
        .single();
      if (fetchErr) {
        logger.warn('[cold-call-analysis] calls_data fallback fetch error', { callId, error: fetchErr.message });
      }
      callsDataId = (fetchedRow as Record<string, unknown> | null)?.['id'] as string | null ?? null;
    }
  }

  logger.debug('[cold-call-analysis] callsDataId resolved', { callId, callsDataId });

  // Step 10: Update conversations
  if (conversationsRowId) {
    try {
      await supabase
        .from('conversations')
        .update({ call_transcript: transcript, audio_file_url: callRecordingUrl })
        .eq('id', conversationsRowId);
    } catch (err: unknown) {
      logger.warn('[cold-call-analysis] conversations update failed', { error: getErrorMessage(err) });
    }
  }

  // Build context object shared by all outcome handlers
  const ctx: ProcessContext = {
    leadRowId,
    leadRow: leadRow as LeadRow,
    callId,
    callsDataId,
    transcript,
    recordingUrl: callRecordingUrl,
    rawBodyStr,
    companyName,
    email,
    leadPhone,
    firstCallOrSecond,
    hubspotVid,
    durationSeconds,
  };

  // Step 11: Route by duration → classify → dispatch
  try {
    if (durationSeconds === 0) {
      await handleNotPickedUp(ctx);
    } else {
      const pickupType = await classifyHumanOrVoicemail(transcript);
      logger.info('[cold-call-analysis] pickup classification', { leadRowId, pickupType });

      if (pickupType === 'voicemail') {
        await handleVoicemail(ctx);
      } else {
        const outcome = await classifyColdCallOutcome(transcript);
        logger.info('[cold-call-analysis] outcome classification', { leadRowId, outcome });

        switch (outcome) {
          case 'BOOKED':
            await handleBooked(ctx);
            break;
          case 'INTERESTED':
            await handleInterested(ctx);
            break;
          case 'REJECTED':
            await handleRejected(ctx);
            break;
          case 'REQUESTED CALLBACK':
            await handleRequestedCallback(ctx);
            break;
          case 'EMAIL INFORMATION':
            await handleEmailInformation(ctx);
            break;
          case 'NOT RIGHT PERSON':
            await handleNotRightPerson(ctx);
            break;
          default:
            await handleInterested(ctx);
            break;
        }
      }
    }
  } catch (err: unknown) {
    logger.error('[cold-call-analysis] outcome handler threw', { leadRowId, error: getErrorMessage(err) });
  }

  // Step 12: Post-outcome - generate summary and update common fields in parallel
  const [callSummary] = await Promise.allSettled([
    generateColdCallSummary(transcript),
    updateCommonLeadFields(ctx),
  ]);

  const summary = callSummary.status === 'fulfilled' ? callSummary.value : '';

  // Update calls_data and conversations with summary
  await Promise.allSettled([
    callsDataId && summary
      ? supabase.from('calls_data').update({ call_summary: summary }).eq('id', callsDataId)
      : Promise.resolve(),

    conversationsRowId && summary
      ? supabase.from('conversations').update({ call_summary: summary }).eq('id', conversationsRowId)
      : Promise.resolve(),

    // Log HubSpot call activity
    hubspotVid
      ? logCallActivity(hubspotVid, {
          duration: durationSeconds * 1000,
          body: summary || `Cold call ${firstCallOrSecond === '1' ? '1' : '2'} - ${companyName}`,
          status: durationSeconds === 0 ? 'NO_ANSWER' : 'COMPLETED',
          direction: 'OUTBOUND',
          subject: `Cold Call ${firstCallOrSecond === '1' ? '1' : '2'} - ${companyName}`,
        })
      : Promise.resolve(),

    // Increment calls_sent analytics
    supabase.rpc('increment_call_analytics', { p_column_name: 'calls_sent' }),
  ]);

  logger.info('[cold-call-analysis] processing complete', { leadRowId, callId });
}

// ─────────────────────────────────────────────────────────────────────────────
// Express handler (exported)
// ─────────────────────────────────────────────────────────────────────────────

export async function handleColdCallAnalysisWebhook(req: Request, res: Response): Promise<void> {
  res.status(200).json({ received: true });

  try {
    await processColdCallAnalysis(req.body as Record<string, unknown>);
  } catch (err: unknown) {
    logger.error('[cold-call-analysis] unhandled error in processColdCallAnalysis', { error: getErrorMessage(err) });
  }
}
