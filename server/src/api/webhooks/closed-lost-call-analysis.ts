import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { logCallActivity, updateContactProperties } from '../../services/hubspot';
import { getAiReply } from '../../services/ai';
import { insertClosedLostLog, countDialsToday } from '../../db/closed-lost-logs';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
} from '../../services/appointment-booking';
import { bookViaCalCom } from '../../services/cal-com';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import { logger } from '../../utils/logger';

const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// ── Types ─────────────────────────────────────────────────────────────────────

type PickupType   = 'human' | 'voicemail' | 'not_picked_up';
type CallOutcome  = 'BOOKED' | 'INTERESTED' | 'REJECTED' | 'REQUESTED CALLBACK' | 'UNKNOWN';

// ── Helpers ───────────────────────────────────────────────────────────────────

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function flattenBody(body: Record<string, unknown>): {
  flat: Record<string, unknown>;
  metadata: Record<string, unknown>;
  event: string;
} {
  const nested   = (body['call'] ?? {}) as Record<string, unknown>;
  const flat     = { ...body, ...nested };
  const metadata = (flat['metadata'] ?? {}) as Record<string, unknown>;
  const event    = typeof body['event'] === 'string' ? body['event'] : '';
  return { flat, metadata, event };
}

function pickStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

function parseDurationSeconds(flat: Record<string, unknown>): number {
  const joinedTs = pickStr(flat, 'joined');
  const endedTs  = pickStr(flat, 'ended');
  if (joinedTs && endedTs) {
    return Math.max(0, Math.round((new Date(endedTs).getTime() - new Date(joinedTs).getTime()) / 1000));
  }
  const billed = pickStr(flat, 'billedDuration', 'billed_duration') ?? '';
  const match  = billed.match(/^(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

// ── Transcript fetch ──────────────────────────────────────────────────────────

async function fetchTranscript(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    const resp    = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/messages`,
      { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
    );
    const results = (resp.data?.results ?? resp.data ?? []) as unknown[];
    if (!Array.isArray(results)) return '';

    interface Line { role: string; text: string; }
    const lines: Line[] = results
      .map((m): Line | null => {
        if (typeof m !== 'object' || m === null) return null;
        const msg     = m as Record<string, unknown>;
        const rawRole = String(msg['role'] ?? '');
        const role    = rawRole.toUpperCase().includes('USER') ? 'user'
          : rawRole.toUpperCase().includes('AGENT') ? 'agent' : rawRole;
        const text    = String(msg['text'] ?? msg['content'] ?? '').trim();
        return text ? { role, text } : null;
      })
      .filter((l): l is Line => l !== null);

    const merged: Line[] = [];
    for (const line of lines) {
      const last = merged[merged.length - 1];
      if (last && last.role === line.role) {
        merged[merged.length - 1] = { role: last.role, text: `${last.text} ${line.text}` };
      } else {
        merged.push({ ...line });
      }
    }
    return merged.map((l) => `${l.role}: ${l.text}`).join('\n');
  } catch (err) {
    logger.warn('[cl-call-analysis] transcript fetch failed', { callId, error: getErrorMessage(err) });
    return '';
  }
}

async function fetchRecordingUrl(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    const resp = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/recording`,
      { headers: { 'X-API-Key': apiKey }, timeout: 10000, maxRedirects: 0, validateStatus: (s) => s === 302 || (s >= 200 && s < 300) },
    );
    return (resp.headers['location'] as string | undefined) ?? '';
  } catch { return ''; }
}

// ── AI classification ─────────────────────────────────────────────────────────

async function classifyPickup(transcript: string, durationSeconds: number): Promise<PickupType> {
  if (durationSeconds === 0 || !transcript.trim()) return 'not_picked_up';
  try {
    const { reply } = await getAiReply(
      [{ role: 'user', content: `TRANSCRIPT:\n${transcript}\n\nCall duration: ${durationSeconds}s` }],
      `You label transcripts of re-engagement calls made for ${BUSINESS_NAME} to past opportunities.
Reply with exactly one word: "human", "voicemail", or "not_picked_up".
- human: a person spoke and engaged
- voicemail: a recorded greeting or answering machine
- not_picked_up: no answer, an immediate hang up, or zero duration
Reply with the word only.`,
    );
    const r = reply.trim().toLowerCase();
    if (r === 'human')    return 'human';
    if (r === 'voicemail') return 'voicemail';
    return 'not_picked_up';
  } catch {
    return durationSeconds > 20 ? 'human' : 'not_picked_up';
  }
}

async function classifyOutcome(transcript: string): Promise<CallOutcome> {
  if (!transcript.trim()) return 'UNKNOWN';
  try {
    const { reply } = await getAiReply(
      [{ role: 'user', content: `TRANSCRIPT:\n${transcript}` }],
      `You label the result of a re-engagement call made for ${BUSINESS_NAME} to a contact whose earlier deal was closed as lost.
BOOKED - agreed to a new meeting and scheduled it
INTERESTED - interested, no confirmed time
REJECTED - clearly not interested, or asked not to be contacted
REQUESTED CALLBACK - asked to be called at a specific time
UNKNOWN - unclear
Reply with one uppercase label only.`,
    );
    const r = reply.trim().toUpperCase();
    if (['BOOKED', 'INTERESTED', 'REJECTED', 'REQUESTED CALLBACK'].includes(r)) return r as CallOutcome;
    return 'UNKNOWN';
  } catch { return 'UNKNOWN'; }
}

async function generateCallSummary(transcript: string, outcome: CallOutcome): Promise<string> {
  if (!transcript.trim()) return `No answer / voicemail. Outcome: ${outcome}`;
  try {
    const { reply } = await getAiReply(
      [{ role: 'user', content: `TRANSCRIPT:\n${transcript}\nOUTCOME: ${outcome}` }],
      `Write a concise 2-3 sentence summary of this closed-lost re-engagement call. Include: what was discussed, the outcome (${outcome}), and any next steps mentioned. Be factual and professional.`,
    );
    return reply.trim();
  } catch {
    return `Outcome: ${outcome}. Call analyzed.`;
  }
}

// ── Conversations update ──────────────────────────────────────────────────────

async function updateConversations(
  leadId: string,
  convId: string | null,
  transcript: string,
  summary: string,
  recordingUrl: string,
  stepKey: string,
  outcome: string,
): Promise<void> {
  try {
    const transcriptWithMeta = `[Closed Lost Re-engagement - ${stepKey} | Outcome: ${outcome}]\n\n${transcript}`;
    const updatePayload: Record<string, string> = {
      call_transcript: transcriptWithMeta,
      call_summary:    summary,
      updated_at:      new Date().toISOString(),
    };
    if (recordingUrl) updatePayload['audio_file_url'] = recordingUrl;

    if (convId) {
      await supabase.from('conversations').update(updatePayload).eq('id', convId);
    } else {
      const { data: conv } = await supabase
        .from('conversations')
        .select('id')
        .eq('lead', leadId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (conv) {
        await supabase.from('conversations').update(updatePayload).eq('id', (conv as { id: string }).id);
      }
    }
    logger.info('[cl-call-analysis] conversations updated', { leadId, stepKey, outcome });
  } catch (err) {
    logger.warn('[cl-call-analysis] conversations update failed (non-fatal)', { leadId, error: getErrorMessage(err) });
  }
}

// ── Double-dial scheduling ────────────────────────────────────────────────────

// Note: setTimeout is in-process only - a PM2 restart will drop any pending double-dial timers.
// Acceptable for best-effort double-dial; no durable job store is needed for this use case.
function scheduleDoubleDial(leadId: string, stepKey: string, delayMs: number): void {
  setTimeout(async () => {
    try {
      // Import here to avoid circular deps
      const { sendClosedLostCall } = await import('../../services/closed-lost-calls');
      logger.info('[cl-call-analysis] double-dial firing', { leadId, stepKey });
      await sendClosedLostCall(leadId, stepKey, true);
    } catch (err) {
      logger.error('[cl-call-analysis] double-dial failed', { leadId, stepKey, error: getErrorMessage(err) });
    }
  }, delayMs);
}

// ── Main webhook handler ──────────────────────────────────────────────────────

export async function handleClosedLostCallAnalysis(req: Request, res: Response): Promise<void> {
  res.status(200).json({ received: true });

  const body               = req.body as Record<string, unknown>;
  const { flat, metadata, event } = flattenBody(body);

  if (event !== 'call.ended') {
    logger.debug('[cl-call-analysis] ignoring event', { event });
    return;
  }

  const callId          = pickStr(flat, 'callId', 'call_id', 'id') ?? '';
  const leadId          = (metadata['lead_id'] as string | undefined) ?? '';
  const stepKey         = (metadata['step_key'] as string | undefined) ?? '';
  const isDoubleDial    = metadata['double_dial'] === 'true';
  const durationSeconds = parseDurationSeconds(flat);

  logger.info('[cl-call-analysis] call.ended received', {
    callId, leadId, stepKey, isDoubleDial, durationSeconds,
  });

  if (!leadId) {
    logger.warn('[cl-call-analysis] no lead_id in metadata - cannot process', { callId });
    return;
  }

  // Fetch lead
  const { data: leadData } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, hubspot_contact_vid, conversation, appointment_booked_for, hubspot_meeting_id, website')
    .eq('id', leadId)
    .single();

  const lead = leadData as {
    id: string; contact_name: string | null; email: string | null;
    phone: string | null; company_name: string | null;
    hubspot_contact_vid: string | null; conversation: string | null;
    appointment_booked_for: string | null; hubspot_meeting_id: string | null;
    website: string | null;
  } | null;

  if (!lead) {
    logger.error('[cl-call-analysis] lead not found', { leadId, callId });
    return;
  }

  // Fetch transcript + recording in parallel
  const [transcript, recordingUrl] = await Promise.all([
    fetchTranscript(callId),
    fetchRecordingUrl(callId),
  ]);

  // Classify pickup type
  const pickupType = await classifyPickup(transcript, durationSeconds);
  logger.info('[cl-call-analysis] pickup classified', { leadId, callId, pickupType, durationSeconds });

  if (pickupType === 'human') {
    const outcome      = await classifyOutcome(transcript);
    const finalSummary = await generateCallSummary(transcript, outcome);

    logger.info('[cl-call-analysis] human outcome', { leadId, callId, outcome, stepKey });

    if (outcome === 'BOOKED') {
      // Guard: skip re-booking if lead already has a future appointment (booked via in-call tool)
      if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
        logger.info('[cl-call-analysis] lead already has future appointment (booked via in-call tool) - skipping re-booking', {
          leadId, appointmentBookedFor: lead.appointment_booked_for,
        });
        // Fill in hubspot_meeting_id if the tool's async background task didn't complete
        if (!lead.hubspot_meeting_id && lead.hubspot_contact_vid) {
          const vidToLookup = lead.hubspot_contact_vid;
          void (async () => {
            try {
              const meetingId = await getHubSpotMeetingId(vidToLookup);
              if (meetingId) {
                await supabase.from('leads').update({ hubspot_meeting_id: meetingId }).eq('id', leadId);
                logger.info('[cl-call-analysis] hubspot_meeting_id filled in after tool booking', { leadId, meetingId });
              }
            } catch (fillErr: unknown) {
              logger.warn('[cl-call-analysis] fill-in getHubSpotMeetingId failed', { leadId, error: getErrorMessage(fillErr) });
            }
          })();
        }
        // Still stop all sequences - idempotent, safe to call again
        void stopAllSequencesForAppointment({
          leadId,
          email: lead.email ?? null,
          instantlyLeadId: null,
        }).catch(err =>
          logger.warn('[cl-call-analysis] stopAllSequencesForAppointment failed (tool-booked path)', { leadId, error: getErrorMessage(err) }),
        );
      } else if (lead.email) {
        try {
          const apptDatetimeStr = await extractAppointmentDatetime(transcript);
          if (apptDatetimeStr && apptDatetimeStr !== 'NO_APPOINTMENT_FOUND') {
            const apptResult = parseAppointmentTime(apptDatetimeStr);
            const firstName = lead.contact_name?.split(' ')[0] ?? '';
            const lastName  = lead.contact_name?.split(' ').slice(1).join(' ') ?? '';

            let bookingResult: { success: boolean; uid?: string; meetingLink?: string; error?: string };
            try {
              bookingResult = await bookViaCalCom({
                hubspotVid: lead.hubspot_contact_vid,
                firstName,
                lastName,
                email: lead.email,
                phoneNumber: lead.phone ?? '',
                startTimeMs: apptResult.utcTimestampMs,
                companyName: lead.company_name ?? '',
                leadId,
              });
            } catch (bookErr: unknown) {
              bookingResult = { success: false, error: bookErr instanceof Error ? bookErr.message : String(bookErr) };
            }

            if (bookingResult.success) {
              const meetingLink = bookingResult.meetingLink ?? '';
              let meetingId = '';
              if (lead.hubspot_contact_vid) {
                meetingId = await getHubSpotMeetingId(lead.hubspot_contact_vid).catch(() => '');
              }

              await supabase.from('leads').update({
                appointment_booked_for:            apptResult.formattedTime,
                appointment_booked_for_hubspot_tz: apptResult.standardTime,
                hubspot_meeting_link:              meetingLink || null,
                hubspot_meeting_id:                meetingId || null,
                hubspot_meeting_calendar_event_id: bookingResult.uid || null,
                cal_com_booking_uid:               bookingResult.uid || null,
                status:                            'Appointment Booked, Closed Lost Call',
                outreach_status:                   'paused_appointment_booked',
                appointment_noshow_followup_sequence_active: false,
              }).eq('id', leadId);

              await triggerAttendanceManagement({
                leadId,
                appointmentAt:    apptResult.standardTime,
                phoneNumber:      lead.phone ?? '',
                firstName,
                lastName,
                hubspotMeetingId: meetingId,
                hubspotContactId: lead.hubspot_contact_vid ?? '',
              }).catch(() => {});

              void enrollBookedLeadInOnePagerCampaign({
                id: leadId,
                email: lead.email ?? null,
                contact_name: lead.contact_name ?? null,
                company_name: lead.company_name ?? null,
              });

              // Stop all follow-up sequences - appointment confirmed
              await stopAllSequencesForAppointment({
                leadId,
                email: lead.email ?? null,
                instantlyLeadId: null,
              });

              logger.info('[cl-call-analysis] appointment booked from CL call', {
                leadId, meetingId, formattedTime: apptResult.formattedTime,
              });
            } else {
              logger.error('[cl-call-analysis] booking failed', { leadId, error: bookingResult.error });
            }
          } else {
            logger.warn('[cl-call-analysis] BOOKED outcome but no appointment datetime in transcript', { leadId });
          }
        } catch (err) {
          logger.error('[cl-call-analysis] booking error (non-fatal)', { leadId, error: getErrorMessage(err) });
        }
      }

      // Mark CL outreach complete (stops further CL steps)
      const { error: completeErr } = await supabase.rpc('cl_complete_lead', { p_lead_id: leadId });
      if (completeErr) {
        logger.error('[cl-call-analysis] cl_complete_lead failed', { leadId, error: getErrorMessage(completeErr) });
      } else {
        logger.info('[cl-call-analysis] lead completed - BOOKED', { leadId });
      }
    } else if (outcome === 'REJECTED') {
      const { error: skipErr } = await supabase.rpc('cl_skip_lead', { p_lead_id: leadId });
      if (skipErr) {
        logger.error('[cl-call-analysis] cl_skip_lead failed', { leadId, error: getErrorMessage(skipErr) });
      } else {
        logger.info('[cl-call-analysis] lead skipped - REJECTED', { leadId });
      }
    }

    await updateConversations(
      leadId, lead.conversation, transcript, finalSummary, recordingUrl, stepKey, outcome,
    );

    await insertClosedLostLog({
      lead_id:  leadId,
      step_key: stepKey,
      channel:  'call',
      status:   `human_${outcome.toLowerCase().replace(/ /g, '_')}`,
      metadata: { callId, durationSeconds, pickupType, outcome },
    });

    if (lead.hubspot_contact_vid) {
      try {
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `Closed Lost Re-engagement Call - ${stepKey}`,
          body:      `[Closed Lost - ${stepKey}]\nOutcome: ${outcome}\nDuration: ${durationSeconds}s\n\nSummary: ${finalSummary}\n\nFull Transcript:\n${transcript}`,
          direction: 'OUTBOUND',
          status:    'COMPLETED',
          duration:  durationSeconds,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `Closed Lost Call ${stepKey} - ${outcome}`,
        });
        if (outcome === 'BOOKED') {
          await updateContactProperties(lead.hubspot_contact_vid, {
            hs_lead_status: 'IN_PROGRESS',
          });
        }
        logger.info('[cl-call-analysis] HubSpot updated', { leadId, outcome });
      } catch (err) {
        logger.error('[cl-call-analysis] HubSpot update failed (non-fatal)', { leadId, error: getErrorMessage(err) });
      }
    }

    if (callId) {
      const { error: analyticsErr } = await supabase.from('call_analytics').update({
        call_status:           pickupType,
        call_duration_seconds: durationSeconds,
        appointment_booked:    outcome === 'BOOKED',
        voicemail_left:        false,
      }).eq('call_id', callId);
      if (analyticsErr) logger.warn('[cl-call-analysis] call_analytics update failed', { error: analyticsErr.message });
    }

  } else {
    // Voicemail or no answer
    const pickupLabel = pickupType === 'voicemail' ? 'Voicemail left' : 'No answer';
    logger.info('[cl-call-analysis] no human pickup', { leadId, callId, pickupType });

    await updateConversations(
      leadId, lead.conversation,
      transcript || `[${pickupLabel}]`,
      `${stepKey}: ${pickupLabel}. Duration: ${durationSeconds}s`,
      recordingUrl, stepKey, pickupType,
    );

    await insertClosedLostLog({
      lead_id:  leadId,
      step_key: stepKey,
      channel:  'call',
      status:   pickupType,
      metadata: { callId, durationSeconds, isDoubleDial },
    });

    // Double-dial logic: max 2 dials/day, only on non-double-dial calls
    if (!isDoubleDial) {
      const dialsToday = await countDialsToday(leadId);
      if (dialsToday < 2) {
        logger.info('[cl-call-analysis] scheduling double-dial in 30 min', { leadId, stepKey, dialsToday });
        scheduleDoubleDial(leadId, stepKey, 30 * 60 * 1000);
      }
    }

    if (lead.hubspot_contact_vid) {
      try {
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `Closed Lost Re-engagement Call - ${stepKey}`,
          body:      `[Closed Lost - ${stepKey}] ${pickupLabel}. Duration: ${durationSeconds}s. Call ID: ${callId}`,
          direction: 'OUTBOUND',
          status:    'COMPLETED',
          duration:  durationSeconds,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `Closed Lost Call ${stepKey} - ${pickupLabel}`,
        });
      } catch (err) {
        logger.error('[cl-call-analysis] HubSpot log failed (non-fatal)', { leadId, error: getErrorMessage(err) });
      }
    }

  }

  logger.info('[cl-call-analysis] processing complete', {
    callId, leadId, pickupType, stepKey, company: lead.company_name,
  });
}
