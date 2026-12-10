import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { logCallActivity, updateContactProperties } from '../../services/hubspot';
import { getAiReply } from '../../services/ai';
import { logger } from '../../utils/logger';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
} from '../../services/appointment-booking';
import { bookViaCalCom, formatAppointmentTimeLocal } from '../../services/cal-com';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';

const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// ── Types ─────────────────────────────────────────────────────────────────────

type PickupType = 'human' | 'voicemail' | 'not_picked_up';
type CallOutcome = 'BOOKED' | 'INTERESTED' | 'REJECTED' | 'REQUESTED CALLBACK' | 'UNKNOWN';

// ── Helpers ───────────────────────────────────────────────────────────────────

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function flattenBody(body: Record<string, unknown>): {
  flat: Record<string, unknown>; metadata: Record<string, unknown>; event: string;
} {
  const nested = (body['call'] ?? {}) as Record<string, unknown>;
  const flat: Record<string, unknown> = { ...body, ...nested };
  const metadata = (flat['metadata'] ?? {}) as Record<string, unknown>;
  const event = typeof body['event'] === 'string' ? body['event'] : '';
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
  const match = billed.match(/^(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

// ── Webhook secret verification ───────────────────────────────────────────────
// Ultravox sends the raw secret in X-Ultravox-Signature header.
// Extra soft check: warn on mismatch only. The router already enforces WEBHOOK_SECRET.

function verifyWebhookSecret(req: Request): void {
  const expectedSecret = process.env.NOSHOW_ULTRAVOX_WEBHOOK_SECRET;
  if (!expectedSecret) return; // no secret configured - skip check

  const incoming =
    (req.headers['x-ultravox-signature'] as string | undefined) ??
    (req.headers['svix-signature'] as string | undefined) ??
        '';

  if (incoming && !incoming.includes(expectedSecret)) {
    logger.warn('[noshow-call-analysis] webhook signature mismatch - processing anyway');
  }
}

// ── Transcript fetch ──────────────────────────────────────────────────────────

async function fetchTranscript(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    const resp = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/messages`,
      { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
    );
    const results: unknown[] = resp.data?.results ?? resp.data ?? [];
    if (!Array.isArray(results)) return '';

    interface Line { role: string; text: string; }
    const lines: Line[] = results
      .map((m: unknown): Line | null => {
        if (typeof m !== 'object' || m === null) return null;
        const msg = m as Record<string, unknown>;
        const rawRole = String(msg['role'] ?? '');
        const role = rawRole.toUpperCase().includes('USER') ? 'user'
          : rawRole.toUpperCase().includes('AGENT') ? 'agent' : rawRole;
        const text = String(msg['text'] ?? msg['content'] ?? '').trim();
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
    return merged.map(l => `${l.role}: ${l.text}`).join('\n');
  } catch (err) {
    logger.warn('[noshow-call-analysis] transcript fetch failed', { callId, error: getErrorMessage(err) });
    return '';
  }
}

// ── Recording URL fetch ───────────────────────────────────────────────────────

async function fetchRecordingUrl(callId: string): Promise<string> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return '';
  try {
    const resp = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/recording`,
      { headers: { 'X-API-Key': apiKey }, timeout: 10000, maxRedirects: 0, validateStatus: (s) => s === 302 || (s >= 200 && s < 300) },
    );
    return (resp.headers['location'] as string | undefined) ?? '';
  } catch {
    return '';
  }
}

// ── AI classification ─────────────────────────────────────────────────────────

async function classifyPickup(transcript: string, durationSeconds: number): Promise<PickupType> {
  if (durationSeconds === 0 || !transcript.trim()) return 'not_picked_up';
  try {
    const { reply } = await getAiReply(
      [{ role: 'user', content: `TRANSCRIPT:\n${transcript}\n\nCall duration: ${durationSeconds}s` }],
      `You label transcripts of follow-up calls made for ${BUSINESS_NAME} after a missed meeting.
Reply with exactly one word: "human", "voicemail", or "not_picked_up".
- human: a person spoke and engaged
- voicemail: a recorded greeting or answering machine
- not_picked_up: no answer, an immediate hang up, or zero duration
Reply with the word only.`,
    );
    const r = reply.trim().toLowerCase();
    if (r === 'human') return 'human';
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
      `You label the result of a follow-up call made for ${BUSINESS_NAME} to a contact who missed a scheduled meeting.
BOOKED - agreed to a new time and scheduled it
INTERESTED - interested, no confirmed time
REJECTED - clearly not interested, or asked not to be contacted
REQUESTED CALLBACK - asked to be called at a specific time
UNKNOWN - unclear
Reply with one uppercase label only.`,
    );
    const r = reply.trim().toUpperCase();
    if (['BOOKED', 'INTERESTED', 'REJECTED', 'REQUESTED CALLBACK'].includes(r)) return r as CallOutcome;
    return 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

async function generateCallSummary(transcript: string, outcome: CallOutcome): Promise<string> {
  if (!transcript.trim()) return `No answer / voicemail. Outcome: ${outcome}`;
  try {
    const { reply } = await getAiReply(
      [{ role: 'user', content: `TRANSCRIPT:\n${transcript}\nOUTCOME: ${outcome}` }],
      `Summarise this missed meeting follow-up call in 2 to 3 sentences: topics discussed, the result (${outcome}) and any agreed next step. Stay factual and professional.`,
    );
    return reply.trim();
  } catch {
    return `Outcome: ${outcome}. Call analyzed.`;
  }
}

// ── Conversations table update ────────────────────────────────────────────────

async function updateConversationsWithCallData(
  leadId: string,
  conversationId: string,
  transcript: string,
  summary: string,
  recordingUrl: string,
  stepNumber: number,
  outcome: string,
): Promise<void> {
  try {
    const transcriptWithMeta = `[No-show Follow-up Call - Step ${stepNumber} | Outcome: ${outcome}]\n\n${transcript}`;
    const updatePayload: Record<string, string> = {
      call_transcript: transcriptWithMeta,
      call_summary:    summary,
      updated_at:      new Date().toISOString(),
    };
    if (recordingUrl) updatePayload['audio_file_url'] = recordingUrl;

    if (conversationId) {
      await supabase.from('conversations').update(updatePayload).eq('id', conversationId);
    } else {
      // Fallback: look up by lead
      const { data: conv } = await supabase
        .from('conversations')
        .select('id')
        .eq('lead', leadId)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      if (conv) {
        await supabase.from('conversations').update(updatePayload).eq('id', (conv as { id: string }).id);
      }
    }
    logger.info('[noshow-call-analysis] conversations table updated', { leadId, stepNumber, outcome });
  } catch (err) {
    logger.warn('[noshow-call-analysis] conversations update failed (non-fatal)', { leadId, error: getErrorMessage(err) });
  }
}

// ── Main webhook handler ──────────────────────────────────────────────────────

export async function handleNoshowCallAnalysis(req: Request, res: Response): Promise<void> {
  // Always respond immediately - Ultravox is fire-and-forget
  res.status(200).json({ received: true });

  // Soft-verify webhook secret
  verifyWebhookSecret(req);

  const body = req.body as Record<string, unknown>;
  const { flat, metadata, event } = flattenBody(body);

  if (event !== 'call.ended') {
    logger.debug('[noshow-call-analysis] ignoring event', { event });
    return;
  }

  const callId          = pickStr(flat, 'callId', 'call_id', 'id') ?? '';
  const leadId          = (metadata['lead_row_id'] as string | undefined) ?? '';
  const noShowRowId     = (metadata['noshow_table_row_id'] as string | undefined) ?? '';
  const stepNumber      = parseInt(String(metadata['step_number'] ?? '0'), 10);
  const durationSeconds = parseDurationSeconds(flat);
  const endReason       = pickStr(flat, 'endReason', 'end_reason') ?? 'unknown';

  logger.info('[noshow-call-analysis] call.ended received', {
    callId, leadId, noShowRowId, stepNumber, durationSeconds, endReason,
  });

  if (!leadId) {
    logger.warn('[noshow-call-analysis] no lead_row_id in metadata - cannot process', { callId });
    return;
  }

  // Fetch lead
  const { data: leadData } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, hubspot_contact_vid, appointment_booked_for, hubspot_meeting_id, conversation')
    .eq('id', leadId)
    .single();

  const lead = leadData as {
    id: string; contact_name: string | null; email: string | null;
    phone: string | null; company_name: string | null;
    hubspot_contact_vid: string | null; appointment_booked_for: string | null;
    hubspot_meeting_id: string | null; conversation: string | null;
  } | null;

  if (!lead) {
    logger.error('[noshow-call-analysis] lead not found in DB', { leadId, callId });
    return;
  }

  logger.info('[noshow-call-analysis] lead loaded', {
    leadId, company: lead.company_name, email: lead.email, hasHubspotVid: !!lead.hubspot_contact_vid,
  });

  // Fetch transcript + recording URL in parallel
  const [transcript, recordingUrl] = await Promise.all([
    fetchTranscript(callId),
    fetchRecordingUrl(callId),
  ]);

  logger.info('[noshow-call-analysis] transcript fetched', {
    callId, transcriptLength: transcript.length, hasRecording: !!recordingUrl,
  });

  // Classify pickup type
  const pickupType = await classifyPickup(transcript, durationSeconds);
  logger.info('[noshow-call-analysis] pickup classified', { leadId, callId, pickupType, durationSeconds });

  if (pickupType === 'human') {
    // ── Human pickup: analyze outcome + stop future calls ────────────────────
    const outcome = await classifyOutcome(transcript);
    const finalSummary = await generateCallSummary(transcript, outcome);

    logger.info('[noshow-call-analysis] human outcome classified', { leadId, callId, outcome, stepNumber });

    // Stop further calls for this lead
    await supabase
      .from('leads')
      .update({ followup_call_human_pickup_detected: true, call_summary: finalSummary })
      .eq('id', leadId);

    logger.info('[noshow-call-analysis] followup_call_human_pickup_detected = true', { leadId });

    // Update no_show_followups
    const nsfUpdate: Record<string, unknown> = {
      last_followup_at:   new Date().toISOString(),
      last_followup_step: stepNumber,
      n8n_noshow_followupcall_sending_execution_id: callId,
    };

    if (outcome === 'REJECTED') {
      nsfUpdate['continue_followup_or_not'] = false;
      nsfUpdate['status'] = 'rejected';
      // Also stop SMS sequence
      await supabase
        .from('leads')
        .update({ followup_human_pickup_detected_sms: true })
        .eq('id', leadId);
      logger.info('[noshow-call-analysis] sequence stopped (rejected)', { leadId });
    } else if (outcome === 'BOOKED') {
      nsfUpdate['continue_followup_or_not'] = false;
      nsfUpdate['status'] = 'booked';
      // Skip re-booking if lead already has a future appointment (booked via in-call tool)
      if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
        logger.info('[noshow-call-analysis] lead already has future appointment (booked via in-call tool) - skipping re-booking', {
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
                logger.info('[noshow-call-analysis] hubspot_meeting_id filled in after tool booking', { leadId, meetingId });
              }
            } catch (fillErr: unknown) {
              logger.warn('[noshow-call-analysis] fill-in getHubSpotMeetingId failed', { leadId, error: getErrorMessage(fillErr) });
            }
          })();
        }
        // Still stop all sequences - idempotent, safe to call again
        await stopAllSequencesForAppointment({
          leadId,
          email: lead.email ?? null,
          instantlyLeadId: null,
        });
      } else if (lead.email) {
        try {
          const apptDatetime = await extractAppointmentDatetime(transcript).catch(() => null);
          if (apptDatetime && apptDatetime !== 'NO_APPOINTMENT_FOUND') {
            const apptResult = parseAppointmentTime(apptDatetime);
            const firstName = lead.contact_name?.split(' ')[0] ?? '';
            const lastName  = lead.contact_name?.split(' ').slice(1).join(' ') ?? '';

            const bookResult = await bookViaCalCom({
              hubspotVid: lead.hubspot_contact_vid,
              firstName,
              lastName,
              email: lead.email ?? '',
              phoneNumber: lead.phone ?? '',
              startTimeMs: apptResult.utcTimestampMs,
              companyName: lead.company_name ?? '',
              leadId,
            });

            if (bookResult.success) {
              const confirmedMs = bookResult.startIso
                ? new Date(bookResult.startIso).getTime()
                : apptResult.utcTimestampMs;
              const confirmedFormattedTime = formatAppointmentTimeLocal(confirmedMs);
              const businessLocal = new Date(confirmedMs).toLocaleString('sv-SE', { timeZone: BUSINESS_TIMEZONE });
              const businessLocalIso = businessLocal.replace(' ', 'T');

              const meetingId = lead.hubspot_contact_vid
                ? await getHubSpotMeetingId(lead.hubspot_contact_vid).catch(() => '') ?? ''
                : '';

              await supabase.from('leads').update({
                appointment_booked_for:                      confirmedFormattedTime,
                appointment_booked_for_hubspot_tz:           businessLocalIso,
                hubspot_meeting_link:                        bookResult.meetingLink ?? '',
                hubspot_meeting_calendar_event_id:           bookResult.uid ?? '',
                cal_com_booking_uid:                         bookResult.uid ?? '',
                hubspot_meeting_id:                          meetingId || null,
                appointment_noshow_followup_sequence_active: false,
                outreach_status:                             'paused_appointment_booked',
              }).eq('id', leadId);

              logger.info('[noshow-call-analysis] appointment booked from call', { leadId, meetingId, confirmedFormattedTime });

              if (lead.hubspot_contact_vid) {
                await triggerAttendanceManagement({
                  leadId,
                  appointmentAt:        new Date(confirmedMs).toISOString(),
                  appointmentAtLocal: businessLocalIso,
                  phoneNumber:          lead.phone ?? '',
                  firstName,
                  lastName,
                  hubspotMeetingId:     meetingId,
                  hubspotContactId:     lead.hubspot_contact_vid,
                }).catch(() => {});
              }

              void enrollBookedLeadInOnePagerCampaign({
                id: leadId,
                email: lead.email ?? null,
                contact_name: lead.contact_name ?? null,
                company_name: lead.company_name ?? null,
              });

              await stopAllSequencesForAppointment({
                leadId,
                email: lead.email ?? null,
                instantlyLeadId: null,
              });
            } else {
              logger.error('[noshow-call-analysis] bookViaCalCom failed', { leadId, error: bookResult.error });
            }
          }
        } catch (err) {
          logger.error('[noshow-call-analysis] booking failed (non-fatal)', { leadId, error: getErrorMessage(err) });
        }
      }
    } else if (outcome === 'INTERESTED') {
      nsfUpdate['status'] = 'interested';
    }

    const { error: nsfErr } = await supabase.from('no_show_followups').update(nsfUpdate).eq('id', noShowRowId);
    if (nsfErr) logger.warn('[noshow-call-analysis] no_show_followups update failed', { error: nsfErr.message });

    // Update conversations table
    await updateConversationsWithCallData(
      leadId, lead.conversation ?? '', transcript, finalSummary, recordingUrl, stepNumber, outcome,
    );

    // HubSpot: log full call activity + update properties
    if (lead.hubspot_contact_vid) {
      try {
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `No-show Call Follow-up - Step ${stepNumber}`,
          body:      `[No-show Call Follow-up - Step ${stepNumber}]\nOutcome: ${outcome}\nDuration: ${durationSeconds}s\n\nSummary: ${finalSummary}\n\nFull Transcript:\n${transcript}`,
          direction: 'OUTBOUND',
          status:    'COMPLETED',
          duration:  durationSeconds,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `No-show Call Step ${stepNumber} - ${outcome}`,
          ...(outcome === 'BOOKED' && { outbound_campaign: 'Outbound No-Show Campaign' }),
        });
        logger.info('[noshow-call-analysis] HubSpot updated', { leadId, outcome });
      } catch (err) {
        logger.error('[noshow-call-analysis] HubSpot update failed (non-fatal)', { leadId, error: getErrorMessage(err) });
      }
    }

  } else {
    // ── Voicemail / No answer - continue sequence ────────────────────────────
    const pickupLabel = pickupType === 'voicemail' ? 'Voicemail left' : 'No answer / not picked up';
    logger.info('[noshow-call-analysis] no human pickup - sequence continues', { leadId, callId, pickupType });

    // Update no_show_followups
    const { error: attemptErr } = await supabase.from('no_show_followups').update({
      last_followup_at:   new Date().toISOString(),
      last_followup_step: stepNumber,
      n8n_noshow_followupcall_sending_execution_id: callId,
    }).eq('id', noShowRowId);
    if (attemptErr) logger.warn('[noshow-call-analysis] attempt update failed', { error: attemptErr.message });

    // Update conversations with call attempt
    await updateConversationsWithCallData(
      leadId, lead.conversation ?? '',
      transcript || `[${pickupLabel}]`,
      `Step ${stepNumber}: ${pickupLabel}. Duration: ${durationSeconds}s`,
      recordingUrl, stepNumber, pickupType,
    );

    // HubSpot: log call attempt
    if (lead.hubspot_contact_vid) {
      try {
        await logCallActivity(lead.hubspot_contact_vid, {
          subject:   `No-show Call Follow-up - Step ${stepNumber}`,
          body:      `[No-show Call Follow-up - Step ${stepNumber}] ${pickupLabel}. Duration: ${durationSeconds}s. Call ID: ${callId}`,
          direction: 'OUTBOUND',
          status:    'COMPLETED',
          duration:  durationSeconds,
        });
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: `No-show Call Step ${stepNumber} - ${pickupLabel}`,
        });
        logger.info('[noshow-call-analysis] HubSpot voicemail/no-answer logged', { leadId, pickupType });
      } catch (err) {
        logger.error('[noshow-call-analysis] HubSpot log failed (non-fatal)', { leadId, error: getErrorMessage(err) });
      }
    }

  }

  logger.info('[noshow-call-analysis] processing complete', {
    callId, leadId, pickupType, stepNumber,
    company: lead.company_name,
  });
}
