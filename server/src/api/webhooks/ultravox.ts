import { Request, Response } from 'express';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { supabase } from '../../db/client';
import { logCallActivity, updateContactProperties, getContactByEmail, getContactCompanyAndWebsite } from '../../services/hubspot';
import { addLeadToCampaign, enrollLeadInInfoRequestCampaign } from '../../services/emails';
import { getEmailCampaignByLeadType } from '../../db/mql-sequences';
import { getAiReply } from '../../services/ai';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  extractContactInfo,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
} from '../../services/appointment-booking';
import { bookViaCalCom, formatAppointmentTimeLocal } from '../../services/cal-com';
import { notifyAppointmentBookingFailed } from '../../utils/notifications';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import { sendCall } from '../../services/calls';
import type { Lead } from '../../db/leads';
import { logger } from '../../utils/logger';
import { countCallsToday } from '../../utils/rate-limits';
import { isSafeFileId } from '../../utils/auth';

const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';
const CALL_COST_CENTS_PER_MINUTE = Number(process.env.CALL_COST_CENTS_PER_MINUTE || '10');

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface LeadRow {
  phone: string | null;
  email: string | null;
  hubspot_contact_vid: string | null;
  company_name: string | null;
  contact_name: string | null;
  first_call_sent_or_not: boolean | null;
  first_call_sent_at: string | null;
  all_calls_sent_timestamps: unknown[] | null;
  first_call_or_second: number | null;
  appointment_booked_for: string | null;
  hubspot_meeting_id: string | null;
}

type PickupType = 'human' | 'voicemail' | 'not_picked_up' | 'unknown';

interface PickupClassification {
  type: PickupType;
}

type CallOutcome =
  | 'BOOKED'
  | 'INTERESTED'
  | 'REJECTED'
  | 'REQUESTED CALLBACK'
  | 'EMAIL INFORMATION'
  | 'NOT RIGHT PERSON'
  | 'UNKNOWN';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers (kept from original)
// ─────────────────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Ultravox webhooks nest call data under body.call.
 * Merges both levels so field lookups work regardless of shape.
 */
function flattenBody(body: Record<string, unknown>): {
  flat: Record<string, unknown>;
  metadata: Record<string, unknown>;
  event: string;
  rawBody: string;
} {
  const nested = (body['call'] ?? {}) as Record<string, unknown>;
  const flat: Record<string, unknown> = { ...body, ...nested };
  const metadata = (flat['metadata'] ?? {}) as Record<string, unknown>;
  const event = typeof body['event'] === 'string' ? body['event'] : '';
  const rawBody = JSON.stringify(body, null, 2);
  return { flat, metadata, event, rawBody };
}

function pickStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

/**
 * Calculate duration in seconds from Ultravox joined/ended timestamps.
 * Falls back to parsing billedDuration "123s" string if timestamps missing.
 */
function parseDurationSeconds(flat: Record<string, unknown>): number {
  const joinedTs = pickStr(flat, 'joined');
  const endedTs  = pickStr(flat, 'ended');
  if (joinedTs && endedTs) {
    const diff = new Date(endedTs).getTime() - new Date(joinedTs).getTime();
    return Math.max(0, Math.round(diff / 1000));
  }
  const billed = pickStr(flat, 'billedDuration', 'billed_duration') ?? '';
  const match = billed.match(/^(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}

function randomStr12(): string {
  return Math.random().toString(36).substring(2, 14).padEnd(12, '0');
}

// ─────────────────────────────────────────────────────────────────────────────
// Transcript fetch (improved)
// ─────────────────────────────────────────────────────────────────────────────

interface TranscriptResult {
  transcript: string;
  totalDurationSeconds: number | null;
}

/**
 * Fetch the call transcript from Ultravox API.
 * - Maps roles to human-readable labels
 * - Merges consecutive same-speaker lines
 * - Cleans text
 */
async function fetchUltravoxTranscript(callId: string): Promise<TranscriptResult> {
  const apiKey = process.env.ULTRAVOX_API_KEY;
  if (!apiKey || !callId) return { transcript: '', totalDurationSeconds: null };
  try {
    const response = await axios.get(
      `https://api.ultravox.ai/api/calls/${callId}/messages`,
      { headers: { 'X-API-Key': apiKey }, timeout: 15000 },
    );
    const results: unknown[] = response.data?.results ?? response.data ?? [];
    if (!Array.isArray(results)) return { transcript: '', totalDurationSeconds: null };

    // Extract totalDurationSeconds from last message if present
    let totalDurationSeconds: number | null = null;
    for (const m of results) {
      if (typeof m === 'object' && m !== null) {
        const msg = m as Record<string, unknown>;
        if (typeof msg['totalDurationSeconds'] === 'number') {
          totalDurationSeconds = msg['totalDurationSeconds'];
        }
      }
    }

    // Map roles
    interface Line { role: string; text: string; }
    const lines: Line[] = results
      .map((m: unknown): Line | null => {
        if (typeof m !== 'object' || m === null) return null;
        const msg = m as Record<string, unknown>;
        const rawRole = String(msg['role'] ?? '');
        let role: string;
        if (rawRole.toUpperCase().includes('USER')) {
          role = 'user';
        } else if (rawRole.toUpperCase().includes('AGENT')) {
          role = 'agent';
        } else {
          role = rawRole || 'unknown';
        }
        const rawText = String(msg['text'] ?? msg['content'] ?? '').trim();
        // Clean: remove leading/trailing quotes, fix double spaces
        const text = rawText
          .replace(/^["']|["']$/g, '')
          .replace(/\s{2,}/g, ' ')
          .trim();
        return text ? { role, text } : null;
      })
      .filter((l): l is Line => l !== null);

    // Merge consecutive same-speaker lines
    const merged: Line[] = [];
    for (const line of lines) {
      if (merged.length > 0 && merged[merged.length - 1].role === line.role) {
        const last = merged[merged.length - 1];
        merged[merged.length - 1] = { role: last.role, text: `${last.text} ${line.text}` };
      } else {
        merged.push({ ...line });
      }
    }

    const transcript = merged.map(l => `${l.role}: ${l.text}`).join('\n');
    return { transcript, totalDurationSeconds };
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: transcript fetch failed', { callId, error: getErrorMessage(err) });
    return { transcript: '', totalDurationSeconds: null };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Recording URL fetch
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
    logger.warn('ultravox-webhook: recording URL fetch failed', { callId, error: getErrorMessage(err) });
    return '';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Upload recording to Supabase Storage
// ─────────────────────────────────────────────────────────────────────────────

async function uploadRecordingToSupabaseStorage(
  recordingUrl: string,
  companyName: string,
  callNumber: number,
): Promise<string> {
  if (!recordingUrl) return '';
  try {
    const sanitizedCompanyName = (companyName || 'unknown')
      .replace(/[^a-zA-Z0-9\s-]/g, '')
      .trim()
      .slice(0, 50);
    const filename = `${sanitizedCompanyName} - call ${callNumber} rs ${randomStr12()}.mp3`;

    const downloadResp = await axios.get<ArrayBuffer>(recordingUrl, {
      responseType: 'arraybuffer',
      timeout: 60000,
    });
    const buffer = Buffer.from(downloadResp.data);

    const { error: uploadError } = await supabase.storage
      .from('call recordings')
      .upload(filename, buffer, { contentType: 'audio/mpeg', upsert: false });

    if (uploadError) {
      logger.warn('ultravox-webhook: Supabase storage upload failed', { error: getErrorMessage(uploadError) });
      return recordingUrl;
    }

    const { data: urlData } = supabase.storage.from('call recordings').getPublicUrl(filename);
    return urlData.publicUrl ?? recordingUrl;
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: uploadRecordingToSupabaseStorage failed', { error: getErrorMessage(err) });
    return recordingUrl;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Lead row fetch (with HubSpot VID fallback)
// ─────────────────────────────────────────────────────────────────────────────

async function fetchLeadRow(leadId: string): Promise<LeadRow | null> {
  const { data, error } = await supabase
    .from('leads')
    .select('phone, email, hubspot_contact_vid, company_name, contact_name, first_call_sent_or_not, first_call_sent_at, all_calls_sent_timestamps, first_call_or_second, appointment_booked_for, hubspot_meeting_id')
    .eq('id', leadId)
    .single();
  if (error || !data) return null;
  const row = data as LeadRow;

  // If VID is missing, attempt lookup by email
  if (!row.hubspot_contact_vid && row.email) {
    try {
      const contact = await getContactByEmail(row.email);
      if (contact?.id) {
        row.hubspot_contact_vid = contact.id;
        logger.info('ultravox-webhook: resolved HubSpot VID by email', { leadId, vid: contact.id });
      }
    } catch (hsErr: unknown) {
      logger.warn('ultravox-webhook: getContactByEmail failed', { leadId, error: getErrorMessage(hsErr) });
    }
  }

  return row;
}

// ─────────────────────────────────────────────────────────────────────────────
// Call pickup classification
// ─────────────────────────────────────────────────────────────────────────────

async function classifyCallPickup(
  transcript: string,
  durationSeconds: number,
): Promise<PickupClassification> {
  if (durationSeconds === 0 || (durationSeconds > 0 && !transcript.trim())) {
    return { type: 'not_picked_up' };
  }
  try {
    const result = await getAiReply(
      [
        {
          role: 'user',
          content: `Classify this call recording transcript.
Did a human answer this call, or did voicemail pick up?
Rules:
- Voicemail: automated greeting, beep sounds, caller leaving message, no real conversation
- Human: actual back-and-forth conversation, human greets caller
Output ONLY one word: 'human' or 'voicemail'. Nothing else.

Transcript:
${transcript}`,
        },
      ],
    );
    const answer = result.reply.trim().toLowerCase();
    if (answer.includes('human')) return { type: 'human' };
    return { type: 'voicemail' };
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: classifyCallPickup AI failed', { error: getErrorMessage(err) });
    return { type: 'unknown' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6-outcome call classification
// ─────────────────────────────────────────────────────────────────────────────

async function classifyCallOutcome(transcript: string): Promise<CallOutcome> {
  try {
    const result = await getAiReply(
      [
        {
          role: 'user',
          content: `Analyze this outbound sales call transcript and classify the outcome.
Output ONLY one of these exact values:

BOOKED - The prospect GENUINELY expressed interest in ${BUSINESS_NAME}'s product/services AND agreed to a specific future meeting or demo. Both conditions must be true: (1) real interest shown, (2) time confirmed. Do NOT use this if the person just said "call me back" because they were busy — that is REQUESTED CALLBACK.

INTERESTED - Prospect expressed genuine interest in ${BUSINESS_NAME} but NO specific meeting time was confirmed yet.

REJECTED - Prospect clearly said no, not interested, declined the offer, or asked not to be contacted again.

REQUESTED CALLBACK - Prospect was busy, unavailable, or distracted and asked to be called back at another time WITHOUT expressing genuine product interest. ALSO use this if a time was scheduled but the only reason was they said "call me back later" — they did not engage with what ${BUSINESS_NAME} offers. Key signals: "call me back", "I'm busy", "not a good time", "can you call me tomorrow" with no product discussion.

EMAIL INFORMATION - Prospect asked to receive more information via email before deciding.

NOT RIGHT PERSON - Wrong contact, gatekeeper, wrong number, or person said they don't handle this.

CRITICAL DISTINCTION — BOOKED vs REQUESTED CALLBACK:
- If prospect said "call me back later/tomorrow" and the agent simply scheduled that callback → REQUESTED CALLBACK
- If prospect showed genuine interest in ${BUSINESS_NAME} AND confirmed a meeting/demo time → BOOKED
- When in doubt between BOOKED and REQUESTED CALLBACK, choose REQUESTED CALLBACK

Output ONLY the classification value, nothing else.

Transcript:
${transcript}`,
        },
      ],
    );
    const answer = result.reply.trim().toUpperCase();
    const valid: CallOutcome[] = [
      'BOOKED',
      'INTERESTED',
      'REJECTED',
      'REQUESTED CALLBACK',
      'EMAIL INFORMATION',
      'NOT RIGHT PERSON',
    ];
    for (const v of valid) {
      if (answer.includes(v)) return v;
    }
    return 'UNKNOWN';
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: classifyCallOutcome AI failed', { error: getErrorMessage(err) });
    return 'UNKNOWN';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// AI call summary
// ─────────────────────────────────────────────────────────────────────────────

async function generateCallSummary(
  transcript: string,
  companyName: string,
  contactName: string,
): Promise<string> {
  try {
    const result = await getAiReply(
      [
        {
          role: 'user',
          content: `Generate a detailed call summary for this outreach call.
Company: ${companyName}, Contact: ${contactName}
Include: what happened, prospect's interest level, key statements, objections, outcome, next steps.
Keep it under 200 words. Be specific and factual.

Transcript:
${transcript}`,
        },
      ],
    );
    return result.reply.trim();
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: generateCallSummary AI failed', { error: getErrorMessage(err) });
    return '';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// DB helpers
// ─────────────────────────────────────────────────────────────────────────────

async function updateLeadAfterCall(
  leadId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabase.from('leads').update(updates).eq('id', leadId);
  if (error) {
    logger.warn('ultravox-webhook: updateLeadAfterCall failed', { leadId, error: getErrorMessage(error) });
  }
}

async function insertCallsData(p: {
  callId: string;
  leadId: string;
  conversationsRowId: string;
  transcript: string;
  summary: string;
  callStatus: string;
  durationSeconds: number;
  leadPhone: string;
  recordingUrl: string;
  firstCallOrSecond: number;
  callType: string;
  rawBody: string;
  humanPickupDetected: boolean;
  leadFinalStatus: string;
  followupReason: string;
}): Promise<string> {
  const now = new Date().toISOString();
  const createdAtDate = new Date().toLocaleDateString('en-CA', { timeZone: BUSINESS_TIMEZONE });
  const costToCents = Math.floor(p.durationSeconds / 60) * CALL_COST_CENTS_PER_MINUTE;

  // Idempotency guard: if a row already exists for this call_id, return its ID
  // without inserting a duplicate (replay and retry safety).
  if (p.callId) {
    const { data: existing } = await supabase
      .from('calls_data')
      .select('id')
      .eq('call_id', p.callId)
      .maybeSingle();
    if (existing?.id) {
      logger.info('ultravox-webhook: calls_data row already exists, skipping insert', {
        leadId: p.leadId,
        callId: p.callId,
        callsDataId: existing.id,
      });
      return existing.id as string;
    }
  }

  const { data, error } = await supabase.from('calls_data').insert({
    called_time: now,
    call_id: p.callId || null,
    lead_id: p.leadId,
    conversation_id: p.conversationsRowId || null,
    call_transcript: p.transcript || null,
    call_summary: p.summary || null,
    call_status: p.callStatus || 'ended',
    call_made_at: now,
    total_duration_seconds: p.durationSeconds,
    lead_phone_number: p.leadPhone || null,
    call_recording_url: p.recordingUrl || null,
    first_call_or_second: p.firstCallOrSecond,
    call_type_normal_or_followup: p.callType === 'initial' ? 'normal' : 'followup',
    all_call_data: p.rawBody || null,
    created_at_date: createdAtDate,
    cost_to_show_in_cents: costToCents,
    followup_call_human_pickup_detected: p.humanPickupDetected,
    lead_final_status: p.leadFinalStatus || null,
    followup_reason: p.followupReason || null,
  }).select('id').single();

  if (error) {
    logger.warn('ultravox-webhook: calls_data insert failed', { leadId: p.leadId, error: error?.message, details: error?.details, code: error?.code });
    return '';
  }

  const insertedId = (data as { id: string } | null)?.id ?? '';
  logger.info('ultravox-webhook: [STEP 2/4] calls_data row inserted', {
    leadId: p.leadId,
    callId: p.callId,
    callsDataId: insertedId,
    durationSeconds: p.durationSeconds,
    transcriptChars: p.transcript.length,
    hasSummary: !!p.summary,
    hasRecording: !!p.recordingUrl,
  });
  return insertedId;
}

async function updateConversationsRow(
  convId: string,
  transcript: string,
  summary: string,
  recordingUrl: string,
  leadId: string,
): Promise<void> {
  const now = new Date().toISOString();
  const today = now.split('T')[0] ?? now.slice(0, 10);
  const payload = {
    call_transcript: transcript || null,
    call_summary: summary || null,
    audio_file_url: recordingUrl || null,
    updated_at: now,
    updated_at_date: today,
  };

  // If we have a conversations row ID, update it directly
  if (convId) {
    const { error } = await supabase.from('conversations').update(payload).eq('id', convId);
    if (error) logger.warn('ultravox-webhook: conversations update failed', { convId, error: getErrorMessage(error) });
    else logger.info('ultravox-webhook: [STEP 3/4] conversations row updated', { convId });
    return;
  }

  // No convId - find existing call row for this lead or create one
  const { data: existing, error: findError } = await supabase
    .from('conversations')
    .select('id')
    .eq('lead', leadId)
    .eq('conversation_type', 'call')
    .maybeSingle();

  if (findError) {
    logger.warn('ultravox-webhook: conversations lookup failed', { leadId, error: getErrorMessage(findError) });
    return;
  }

  if (existing) {
    // Row exists - update it
    const { error } = await supabase.from('conversations').update(payload).eq('id', existing.id);
    if (error) logger.warn('ultravox-webhook: conversations update (found) failed', { leadId, convId: existing.id, error: getErrorMessage(error) });
    else logger.info('ultravox-webhook: [STEP 3/4] conversations row updated (found by lead)', { leadId, convId: existing.id });
  } else {
    // No row exists - create one
    const { data: inserted, error: insertError } = await supabase.from('conversations').insert({
      lead: leadId,
      conversation_type: 'call',
      created_at: now,
      created_at_date: today,
      ...payload,
    }).select('id').single();
    if (insertError) logger.warn('ultravox-webhook: conversations insert failed', { leadId, error: getErrorMessage(insertError) });
    else logger.info('ultravox-webhook: [STEP 3/4] conversations row created', { leadId, convId: (inserted as { id: string } | null)?.id });
  }
}

async function updateOutreachLog(
  leadId: string,
  callId: string,
  callStatus: string,
): Promise<void> {
  const logStatus = callStatus === 'ended' ? 'sent' : 'no_answer';
  const { error, count } = await supabase.from('mql_outreach_logs')
    .update({ status: logStatus, ultravox_call_id: callId || null })
    .eq('lead_id', leadId)
    .eq('action_type', 'call')
    .is('ultravox_call_id', null);
  if (error) logger.warn('ultravox-webhook: outreach_log update failed', { leadId, error: getErrorMessage(error) });
  else logger.info('ultravox-webhook: [STEP 4/4] outreach_log updated', { leadId, logStatus, rowsUpdated: count ?? 0 });
}

/**
 * Immediately trigger the second (double-dial) call for a lead.
 * Called when first call was voicemail or not picked up.
 * first_call_or_second is already set to 2 in DB before this runs.
 */
async function triggerSecondCall(leadId: string): Promise<void> {
  const { data, error } = await supabase.from('leads').select('*').eq('id', leadId).single();
  if (error || !data) {
    logger.warn('ultravox-webhook: triggerSecondCall - lead not found (will retry via scheduler at next_outreach_at)', {
      leadId,
      supabaseError: error ? JSON.stringify(error) : null,
      dataIsNull: !data,
    });
    return;
  }

  // Gate: max 2 calls per day per lead
  const rawTimestamps = (data as Record<string, unknown>)['all_calls_sent_timestamps'] as string | null;
  const callsToday = countCallsToday(rawTimestamps);
  if (callsToday >= 2) {
    logger.warn('ultravox-webhook: triggerSecondCall - daily call limit reached (2/day), not triggering second call', {
      leadId, callsToday,
    });
    return;
  }

  try {
    await sendCall(data as Lead, 'call_1');
    logger.info('ultravox-webhook: second call triggered immediately', { leadId });
  } catch (err: unknown) {
    logger.error('ultravox-webhook: triggerSecondCall failed', { leadId, error: getErrorMessage(err) });
  }
}

async function markLeadReadyForSecondCall(leadId: string): Promise<void> {
  const { error } = await supabase
    .from('leads')
    .update({ first_call_or_second: 2 })
    .eq('id', leadId)
    .neq('first_call_or_second', 2);
  if (error) logger.warn('ultravox-webhook: first_call_or_second update failed', { leadId, error: getErrorMessage(error) });
  else logger.info('ultravox-webhook: lead marked ready for second call', { leadId });
}

// ─────────────────────────────────────────────────────────────────────────────
// Call analytics RPC helpers
// ─────────────────────────────────────────────────────────────────────────────

async function incrementAnalytics(columnName: string): Promise<void> {
  try {
    await supabase.rpc('increment_call_analytics', { p_column_name: columnName });
  } catch (err: unknown) {
    logger.warn('ultravox-webhook: increment_call_analytics failed', { columnName, error: getErrorMessage(err) });
  }
}

async function trackCallAnalytics(
  pickup: PickupType,
  outcome: CallOutcome | null,
): Promise<void> {
  await incrementAnalytics('calls_sent');

  if (pickup === 'not_picked_up') {
    await incrementAnalytics('not_picked_up');
  } else if (pickup === 'voicemail') {
    await incrementAnalytics('voicemails');
  } else if (pickup === 'human' && outcome) {
    await incrementAnalytics('calls_picked_up');
    const outcomeColumnMap: Record<CallOutcome, string> = {
      'BOOKED': 'appointments_booked',
      'INTERESTED': 'interested',
      'REJECTED': 'offer_rejected',
      'REQUESTED CALLBACK': 'requested_callback',
      'EMAIL INFORMATION': 'sent_info_email',
      'NOT RIGHT PERSON': 'incorrect_contact_info',
      'UNKNOWN': '',
    };
    const col = outcomeColumnMap[outcome];
    if (col) await incrementAnalytics(col);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Status/outcome mapping helpers
// ─────────────────────────────────────────────────────────────────────────────

function outcomeToLeadStatus(pickup: PickupType, outcome: CallOutcome | null): string {
  if (pickup === 'not_picked_up') return 'Not Picked Up';
  if (pickup === 'voicemail') return 'Voicemail';
  if (!outcome) return 'Call Completed';
  const map: Record<CallOutcome, string> = {
    'BOOKED': 'Appointment Booked - Calls',
    'INTERESTED': 'Interested - Calls',
    'REJECTED': 'Offer Rejected - Calls',
    'REQUESTED CALLBACK': 'Requested Callback',
    'EMAIL INFORMATION': 'More Information Email Sent - Calls',
    'NOT RIGHT PERSON': 'Incorrect Contact Info - Calls',
    'UNKNOWN': 'Call Completed',
  };
  return map[outcome] ?? 'Call Completed';
}

// Maps pickup type + outcome to calls_data.call_status values.
function outcomeToCallStatus(pickup: PickupType, outcome: CallOutcome | null): string {
  if (pickup === 'not_picked_up') return 'not picked up';
  if (pickup === 'voicemail') return 'Voicemail';
  if (!outcome) return 'ended';
  const map: Record<CallOutcome, string> = {
    'BOOKED': 'Appointment Booked - Calls',
    'INTERESTED': 'Interested - Calls',
    'REJECTED': 'Offer Rejected - Calls',
    'REQUESTED CALLBACK': 'Requested Callback',
    'EMAIL INFORMATION': 'More Information Email Sent - Calls',
    'NOT RIGHT PERSON': 'Incorrect Contact Info - Calls',
    'UNKNOWN': 'ended',
  };
  return map[outcome] ?? 'ended';
}

// Maps to calls_data.lead_final_status enum values (lead_final_status_enum).
// These must match the exact enum labels - no " - Calls" suffix allowed.
function outcomeToCallsDataStatus(pickup: PickupType, outcome: CallOutcome | null): string {
  if (pickup === 'not_picked_up') return 'Not Picked Up';
  if (pickup === 'voicemail') return 'Voicemail';
  if (!outcome) return 'Call Sent';
  const map: Record<CallOutcome, string> = {
    'BOOKED': 'Appointment Booked',
    'INTERESTED': 'Interested',
    'REJECTED': 'Offer Rejected',
    'REQUESTED CALLBACK': 'Requested Callback',
    'EMAIL INFORMATION': 'Sent Email With Info',
    'NOT RIGHT PERSON': 'Incorrect Contact Info',
    'UNKNOWN': 'Call Sent',
  };
  return map[outcome] ?? 'Call Sent';
}

function outcomeToHubspotStatus(pickup: PickupType, outcome: CallOutcome | null): string {
  if (pickup === 'not_picked_up') return 'Not Picked Up';
  if (pickup === 'voicemail') return 'Voicemail';
  if (!outcome) return 'Call Completed';
  const map: Record<CallOutcome, string> = {
    'BOOKED': 'Appointment Booked - Calls',
    'INTERESTED': 'Interested - Calls',
    'REJECTED': 'Offer Rejected - Calls',
    'REQUESTED CALLBACK': 'Requested Callback',
    'EMAIL INFORMATION': 'More Information Email Sent',
    'NOT RIGHT PERSON': 'Incorrect Contact Info - Calls',
    'UNKNOWN': 'Call Completed',
  };
  return map[outcome] ?? 'Call Completed';
}

// ─────────────────────────────────────────────────────────────────────────────
// Main webhook handler
// ─────────────────────────────────────────────────────────────────────────────

export async function handleUltravoxWebhook(req: Request, res: Response): Promise<void> {
  // Respond immediately - all processing is async
  res.status(200).json({ received: true });

  const rawBody = (req.body ?? {}) as Record<string, unknown>;
  const { flat, metadata, event, rawBody: rawBodyStr } = flattenBody(rawBody);

  logger.info('ultravox-webhook: ▶ RECEIVED - full raw body', {
    event,
    topLevelKeys: Object.keys(rawBody),
    hasNestedCall: !!rawBody['call'],
    flatKeys: Object.keys(flat),
    metadataKeys: Object.keys(metadata),
    rawBody: rawBodyStr.slice(0, 3000),
  });

  // Only process call.ended events
  if (event !== 'call.ended') {
    logger.info('ultravox-webhook: ✖ SKIPPED - not a call.ended event', { event });
    return;
  }

  const callId     = pickStr(flat, 'callId', 'call_id', 'id') ?? '';
  const endReason  = pickStr(flat, 'endReason', 'end_reason') ?? '';

  // ── Persist full webhook body to disk for replay ──
  if (isSafeFileId(callId)) {
    try {
      const bodiesDir = path.join(process.cwd(), 'webhook-bodies');
      fs.mkdirSync(bodiesDir, { recursive: true });
      fs.writeFileSync(path.join(bodiesDir, `${callId}.json`), rawBodyStr, 'utf8');
      logger.info('ultravox-webhook: full body saved for replay', { callId, path: `webhook-bodies/${callId}.json` });
    } catch (fsErr) {
      logger.warn('ultravox-webhook: failed to save body for replay', { callId, error: getErrorMessage(fsErr) });
    }
  }

  // ── Filter: only process phone calls ──
  // Allow through: (a) calls where clientVersion contains 'phone' (normal connected calls)
  //                (b) calls where endReason === 'unjoined' (phone unreachable - airplane mode,
  //                    switched off, etc.) - clientVersion is null in this case but it's
  //                    still a real outbound call attempt that must be classified as not_picked_up.
  const clientVersion = pickStr(flat, 'clientVersion', 'client_version') ?? '';
  if (!clientVersion.toLowerCase().includes('phone') && endReason !== 'unjoined') {
    logger.info('ultravox-webhook: ✖ SKIPPED - not a phone call', { clientVersion, endReason });
    return;
  }
  const callStatus = 'ended';

  const leadId = pickStr(metadata, 'lead_row_id') ?? pickStr(flat, 'external_call_id') ?? '';

  logger.info('ultravox-webhook: [STEP 1/4] parsed key fields', {
    callId: callId || '(empty)',
    event,
    endReason: endReason || '(empty)',
    leadId: leadId || '(empty - check metadata.lead_row_id)',
    metadataLeadRowId: metadata['lead_row_id'] ?? '(missing)',
    metadataConvRowId: metadata['conversations_row_id'] ?? '(missing)',
    metadataDoubleDial: metadata['double_dial'] ?? '(missing)',
  });

  if (!leadId) {
    logger.warn('ultravox-webhook: ✖ SKIPPED - no lead_row_id in metadata', {
      receivedMetadataKeys: Object.keys(metadata),
      hint: 'Ensure the call request includes metadata.lead_row_id',
    });
    return;
  }

  const conversationsRowId = pickStr(metadata, 'conversations_row_id') ?? '';
  const callType           = pickStr(metadata, 'call_type') ?? 'initial';
  const doubleDial         = String(metadata['double_dial'] ?? '') === 'true';
  // Read first_call_or_second directly from metadata (set by sendCall based on DB value).
  // doubleDial is always true (Ultravox feature flag) so we can't derive call order from it.
  const firstCallOrSecond  = parseInt(pickStr(metadata, 'first_call_or_second') ?? '1', 10) === 2 ? 2 : 1;
  const durationSeconds    = parseDurationSeconds(flat);

  logger.info('ultravox-webhook: parsed call fields', {
    durationSeconds,
    doubleDial,
    firstCallOrSecond,
    callType,
    endReason,
    clientVersion,
  });

  try {
    // ── Fetch external data in parallel ──
    const [leadRow, transcriptResult, ultravoxRecordingUrl] = await Promise.all([
      fetchLeadRow(leadId),
      fetchUltravoxTranscript(callId),
      fetchUltravoxRecordingUrl(callId),
    ]);

    const leadPhone   = leadRow?.phone ?? '';
    const companyName = leadRow?.company_name ?? '';
    const contactName = leadRow?.contact_name ?? '';
    const hubspotVid  = leadRow?.hubspot_contact_vid ?? undefined;

    const { transcript, totalDurationSeconds } = transcriptResult;
    const effectiveDuration = totalDurationSeconds ?? durationSeconds;

    logger.info('ultravox-webhook: fetched external data', {
      leadId,
      leadPhone: leadPhone || '(none)',
      hasHubspotVid: !!hubspotVid,
      transcriptChars: transcript.length,
      transcriptPreview: transcript.slice(0, 200) || '(empty)',
      hasRecording: !!ultravoxRecordingUrl,
    });

    // ── Upload recording to Supabase Storage ──
    const recordingUrl = await uploadRecordingToSupabaseStorage(
      ultravoxRecordingUrl,
      companyName,
      firstCallOrSecond,
    );

    // ── Classify pickup type ──
    const pickup = await classifyCallPickup(transcript, effectiveDuration);
    logger.info('ultravox-webhook: pickup classified', { leadId, pickupType: pickup.type });

    // ── For human calls: classify outcome + generate summary ──
    let outcome: CallOutcome | null = null;
    let aiSummary = '';

    if (pickup.type === 'human') {
      [outcome, aiSummary] = await Promise.all([
        classifyCallOutcome(transcript),
        generateCallSummary(transcript, companyName, contactName),
      ]);
      logger.info('ultravox-webhook: human call analyzed', { leadId, outcome, summaryChars: aiSummary.length });
    }

    const humanPickupDetected = pickup.type === 'human';
    const leadStatus          = outcomeToLeadStatus(pickup.type, outcome);
    const followupReason      = pickup.type === 'not_picked_up'
      ? 'not picked up'
      : pickup.type === 'voicemail'
        ? 'voicemail'
        : (outcome ?? 'unknown');

    // ── Basic DB saves (parallel) ──
    const [callsDataId] = await Promise.all([
      insertCallsData({
        callId,
        leadId,
        conversationsRowId,
        transcript,
        summary: aiSummary,
        callStatus,
        durationSeconds: effectiveDuration,
        leadPhone,
        recordingUrl,
        firstCallOrSecond,
        callType,
        rawBody: rawBodyStr,
        humanPickupDetected,
        leadFinalStatus: outcomeToCallsDataStatus(pickup.type, outcome),
        followupReason,
      }),
      updateConversationsRow(conversationsRowId, transcript, aiSummary, recordingUrl, leadId),
      updateOutreachLog(leadId, callId, callStatus),
    ]);

    // ── Update calls_data.call_status to the final analysed value ──
    // The INSERT hardcodes 'ended'; this update sets the real outcome.
    if (callsDataId) {
      try {
        await supabase.from('calls_data').update({
          call_status: outcomeToCallStatus(pickup.type, outcome),
        }).eq('id', callsDataId);
      } catch (csErr: unknown) {
        logger.error('ultravox-webhook: calls_data call_status update failed', { callsDataId, error: getErrorMessage(csErr) });
      }
    }

    // ── Mark ready for second call (first dial only) ──
    // firstCallOrSecond === 1 means this was the first call → set DB to 2 so
    // the next scheduler call (double dial) uses the "second call" script.
    // firstCallOrSecond === 2 means this was the double dial → reset DB to 1
    // so the next cadence call-pair starts fresh.
    if (firstCallOrSecond === 1) {
      await markLeadReadyForSecondCall(leadId); // sets first_call_or_second = 2 in DB
      // If first call was not answered, immediately send the second (double-dial) call
      if (pickup.type === 'voicemail' || pickup.type === 'not_picked_up') {
        await triggerSecondCall(leadId);
      }
    } else {
      // Second call completed - reset so next cadence call-pair starts fresh.
      // Do NOT re-trigger a third call; let the outreach scheduler handle next steps.
      await supabase.from('leads').update({ first_call_or_second: 1 }).eq('id', leadId);
      logger.info('ultravox-webhook: second call complete, resetting first_call_or_second to 1', { leadId });
    }

    // ── Call analytics RPC ──
    await trackCallAnalytics(pickup.type, outcome);

    // ──────────────────────────────────────────────────────────────
    // Post-analysis: HubSpot + leads updates (each wrapped in try/catch)
    // ──────────────────────────────────────────────────────────────

    // HubSpot: log call activity
    if (hubspotVid) {
      try {
        await logCallActivity(hubspotVid, {
          duration: effectiveDuration,
          body: aiSummary || `Ultravox AI call - ${endReason}`,
          status: 'COMPLETED',
          direction: 'OUTBOUND',
          subject: 'MQL Outreach Call',
        });
        logger.info('ultravox-webhook: HubSpot call activity logged', { hubspotVid });
      } catch (hsErr: unknown) {
        logger.error('ultravox-webhook: HubSpot logCallActivity failed', { leadId, error: getErrorMessage(hsErr) });
      }

      // HubSpot: update contact properties
      try {
        await updateContactProperties(hubspotVid, {
          call_recording_link: recordingUrl,
          call_transcript: transcript,
          call_summary: aiSummary,
          outbound_contact_status: outcomeToHubspotStatus(pickup.type, outcome),
        });
        logger.info('ultravox-webhook: HubSpot contact properties updated', { hubspotVid });
      } catch (hsErr: unknown) {
        logger.error('ultravox-webhook: HubSpot updateContactProperties failed', { leadId, error: getErrorMessage(hsErr) });
      }
    }

    // ── Extract confirmed contact info for outcomes where email/name may be corrected on call ──
    // Applies to EMAIL INFORMATION, REQUESTED CALLBACK (and BOOKED - handled below in its own block).
    // If the person confirmed or provided a different email on the call, that takes priority over DB.
    if ((outcome === 'EMAIL INFORMATION' || outcome === 'REQUESTED CALLBACK') && leadRow) {
      try {
        const { firstName: confirmedFirst, lastName: confirmedLast, email: confirmedEmail } =
          await extractContactInfo(transcript, contactName, leadRow.email ?? '');

        const confirmedName = `${confirmedFirst} ${confirmedLast}`.trim();
        const dbEmail = leadRow.email ?? '';
        const emailChanged = confirmedEmail && confirmedEmail !== dbEmail;
        const nameChanged  = confirmedName && confirmedName !== contactName;

        if (emailChanged || nameChanged) {
          const patch: Record<string, unknown> = {};
          if (emailChanged) patch['email'] = confirmedEmail;
          if (nameChanged)  patch['contact_name'] = confirmedName;
          await updateLeadAfterCall(leadId, patch);
          logger.info('ultravox-webhook: contact info updated from transcript', {
            leadId,
            emailChanged,
            nameChanged,
            confirmedEmail: emailChanged ? confirmedEmail : '(unchanged)',
            confirmedName:  nameChanged  ? confirmedName  : '(unchanged)',
          });
        }

        // For EMAIL INFORMATION: use confirmed email for Instantly info_request enrollment
        if (outcome === 'EMAIL INFORMATION') {
          const enrollEmail   = confirmedEmail || dbEmail;
          const websiteVal    = (leadRow as unknown as Record<string, unknown>)?.['website'] as string ?? '';

          const campaignRow = await getEmailCampaignByLeadType('info_request');
          if (!campaignRow?.instantly_campaign_id) {
            logger.error('ultravox-webhook: No info_request campaign configured in mql_email_sequences', { leadId });
          } else {
            const instantlyLeadId = await enrollLeadInInfoRequestCampaign({
              campaignId: campaignRow.instantly_campaign_id,
              email:       enrollEmail,
              phone:       leadPhone,
              website:     websiteVal,
              companyName: companyName,
              leadId,
            });
            logger.info('ultravox-webhook: Instantly info_request enrolled', {
              leadId,
              instantlyLeadId,
              enrollEmail,
              emailWasConfirmedOnCall: emailChanged,
            });

            await updateLeadAfterCall(leadId, {
              status: 'More Information Email Sent - Calls',
              instantly_lead_id: instantlyLeadId,
            });
          }
        }
      } catch (emailErr: unknown) {
        logger.error('ultravox-webhook: email/name extraction or Instantly enrollment failed', { leadId, error: getErrorMessage(emailErr) });
      }
    }

    // ── Update leads table with all call fields ──
    try {
      const now = new Date().toISOString();
      const businessLocalTime = new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE });

      const existingTimestamps = Array.isArray(leadRow?.all_calls_sent_timestamps)
        ? leadRow.all_calls_sent_timestamps
        : [];
      const callLabel = firstCallOrSecond === 1 ? 'call_1' : 'call_2';
      const updatedTimestamps = [...existingTimestamps, { label: callLabel, timestamp: now }];

      const leadsUpdate: Record<string, unknown> = {
        first_call_sent_or_not: true,
        last_called_at: businessLocalTime,
        all_calls_sent_timestamps: updatedTimestamps,
        status: leadStatus,
        call_summary: aiSummary || null,
        followup_call_human_pickup_detected: humanPickupDetected,
      };

      // Set first_call_sent_at only if not already set
      if (!leadRow?.first_call_sent_at) {
        leadsUpdate['first_call_sent_at'] = now;
      }

      // On REJECTED or NOT RIGHT PERSON: stop retries
      if (outcome === 'REJECTED' || outcome === 'NOT RIGHT PERSON') {
        leadsUpdate['followup_attempt_count'] = 5;
        leadsUpdate['outreach_status'] = 'completed';
      }

      await updateLeadAfterCall(leadId, leadsUpdate);
      logger.info('ultravox-webhook: leads table updated after call', { leadId, leadStatus, outcome });
    } catch (updateErr: unknown) {
      logger.error('ultravox-webhook: leads table update failed', { leadId, error: getErrorMessage(updateErr) });
    }

    // ── Appointment booking fire-and-forget (BOOKED outcome only) ──
    if (outcome === 'BOOKED') {
      void (async () => {
        try {
          // Skip booking if lead already has a future appointment (booked via in-call tool)
          if (leadRow?.appointment_booked_for && new Date(leadRow.appointment_booked_for) > new Date()) {
            logger.info('ultravox-webhook: lead already has future appointment (booked via in-call tool) - skipping Cal.com booking', {
              leadId, appointmentBookedFor: leadRow.appointment_booked_for,
            });
            // Fill in hubspot_meeting_id if the tool's async background task didn't complete
            if (!leadRow.hubspot_meeting_id && hubspotVid) {
              const vidToLookup = hubspotVid;
              void (async () => {
                try {
                  const meetingId = await getHubSpotMeetingId(vidToLookup);
                  if (meetingId) {
                    await supabase.from('leads').update({ hubspot_meeting_id: meetingId }).eq('id', leadId);
                    logger.info('ultravox-webhook: hubspot_meeting_id filled in after tool booking', { leadId, meetingId });
                  }
                } catch (fillErr: unknown) {
                  logger.warn('ultravox-webhook: fill-in getHubSpotMeetingId failed', { leadId, error: getErrorMessage(fillErr) });
                }
              })();
            }
            // Still stop all sequences - idempotent, safe to call again
            void stopAllSequencesForAppointment({
              leadId,
              email: leadRow?.email ?? null,
              instantlyLeadId: null,
            }).catch(err =>
              logger.warn('ultravox-webhook: stopAllSequencesForAppointment failed (tool-booked path)', { leadId, error: getErrorMessage(err) }),
            );
            void enrollBookedLeadInOnePagerCampaign({
              id: leadId,
              email: leadRow?.email ?? null,
              contact_name: contactName || null,
              company_name: leadRow?.company_name ?? null,
            });
            // Stamp calls_data with final booking status
            if (callsDataId) {
              try {
                await supabase.from('calls_data').update({
                  call_status: 'Appointment Booked - Calls',
                  lead_final_status: 'Appointment Booked',
                }).eq('id', callsDataId);
              } catch (cdErr: unknown) {
                logger.error('ultravox-webhook: calls_data booking update failed (tool-booked path)', { callsDataId, error: getErrorMessage(cdErr) });
              }
            }
            return;
          }

          const datetimeStr = await extractAppointmentDatetime(transcript);
          if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
            logger.warn('ultravox-webhook: BOOKED but no datetime extracted from transcript', { leadId });
            return;
          }

          const { formattedTime, standardTime, utcTimestampMs, localIsoTime } = parseAppointmentTime(datetimeStr);

          const { firstName, lastName, email: appointmentEmail } = await extractContactInfo(
            transcript,
            contactName,
            leadRow?.email ?? '',
          );

          // Pull company_name and website from DB first; if either is missing, deep-fetch from HubSpot
          let companyName = leadRow?.company_name?.trim() || '';
          let websiteVal = ((leadRow as unknown as Record<string, unknown>)?.['website'] as string | undefined)?.trim() || '';

          if ((!companyName || !websiteVal) && hubspotVid) {
            logger.info('ultravox-webhook: company/website missing in DB - fetching from HubSpot', {
              leadId, hubspotVid, missingCompany: !companyName, missingWebsite: !websiteVal,
            });
            const hsData = await getContactCompanyAndWebsite(hubspotVid);
            if (!companyName) companyName = hsData.companyName;
            if (!websiteVal) websiteVal = hsData.website;
          }

          // Final fallback
          if (!companyName) companyName = 'Not Provided';
          if (!websiteVal) websiteVal = 'Not Provided';

          // Routing server requires non-empty lastName - use '.' as placeholder
          // when the lead only has a single-word name or AI couldn't extract one
          const safeLastName = lastName.trim() || '.';

          let bookingResult: { success: boolean; uid?: string; meetingLink?: string; startIso?: string; slotSubstituted?: boolean; error?: string };
          try {
            bookingResult = await bookViaCalCom({
              hubspotVid: hubspotVid,
              firstName,
              lastName: safeLastName,
              email: appointmentEmail,
              phoneNumber: leadPhone,
              startTimeMs: utcTimestampMs,
              companyName,
              leadId,
            });
          } catch (bookErr: unknown) {
            bookingResult = { success: false, error: bookErr instanceof Error ? bookErr.message : String(bookErr) };
          }

          if (bookingResult.success) {
            const meetingLink = bookingResult.meetingLink ?? '';
            const calendarEventId = bookingResult.uid ?? '';

            // Use actual Cal.com confirmed time (handles slot substitution correctly)
            const confirmedMs = bookingResult.startIso
              ? new Date(bookingResult.startIso).getTime()
              : utcTimestampMs;
            const confirmedFormattedTime = formatAppointmentTimeLocal(confirmedMs);

            // Update leads table immediately - meeting ID fetched async below
            const bookedEmailPatch: Record<string, unknown> = {
              appointment_booked_for: confirmedFormattedTime,
              appointment_booked_for_hubspot_tz: standardTime,
              hubspot_meeting_link: meetingLink,
              hubspot_meeting_calendar_event_id: calendarEventId,
              hubspot_meeting_id: '',
              appointment_booked_email_to_send_invites_to: appointmentEmail,
              contact_name: `${firstName} ${lastName}`.trim() || contactName,
              appointment_noshow_followup_sequence_active: false,
              followup_call_human_pickup_detected: true,
            };
            // If email was confirmed/corrected on call, update primary email column too
            if (appointmentEmail && appointmentEmail !== (leadRow?.email ?? '')) {
              bookedEmailPatch['email'] = appointmentEmail;
              logger.info('ultravox-webhook: BOOKED - updating leads.email to transcript-confirmed email', {
                leadId, old: leadRow?.email, confirmed: appointmentEmail,
              });
            }
            await updateLeadAfterCall(leadId, bookedEmailPatch);

            // Update HubSpot contact
            if (hubspotVid) {
              try {
                await updateContactProperties(hubspotVid, {
                  appointment_date_and_time: confirmedFormattedTime,
                  custom_meeting_link: meetingLink,
                  work_email: appointmentEmail,
                  outbound_contact_status: 'Appointment Booked - Calls',
                });
              } catch (hsErr: unknown) {
                logger.error('ultravox-webhook: HubSpot booking props update failed', { leadId, error: getErrorMessage(hsErr) });
              }
            }

            // Trigger attendance management immediately (meeting ID may be empty - fills in async below)
            await triggerAttendanceManagement({
              leadId,
              appointmentAt: standardTime,
              appointmentAtLocal: localIsoTime,
              phoneNumber: leadPhone,
              firstName,
              lastName: safeLastName,
              hubspotMeetingId: '',
              hubspotContactId: hubspotVid ?? '',
            });

            // Background: retry fetching meeting ID (HubSpot can take 10-30s to index).
            // Update DB when found - non-blocking so webhook completes immediately.
            if (hubspotVid) {
              const vidForLookup = hubspotVid;
              const leadIdForUpdate = leadId;
              void (async () => {
                const foundMeetingId = await getHubSpotMeetingId(vidForLookup);
                if (foundMeetingId) {
                  try {
                    await supabase.from('leads').update({ hubspot_meeting_id: foundMeetingId }).eq('id', leadIdForUpdate);
                    logger.info('ultravox-webhook: hubspot_meeting_id updated (background)', { leadId: leadIdForUpdate, meetingId: foundMeetingId });
                  } catch (bgErr: unknown) {
                    logger.error('ultravox-webhook: background meeting ID DB update failed', { leadId: leadIdForUpdate, error: getErrorMessage(bgErr) });
                  }
                }
              })();
            }

            // Update calls_data row
            if (callsDataId) {
              try {
                await supabase.from('calls_data').update({
                  call_status: 'Appointment Booked - Calls',
                  lead_final_status: 'Appointment Booked',
                }).eq('id', callsDataId);
              } catch (cdErr: unknown) {
                logger.error('ultravox-webhook: calls_data booking update failed', { callsDataId, error: getErrorMessage(cdErr) });
              }
            }

            // Stop all follow-up sequences - appointment confirmed
            await stopAllSequencesForAppointment({
              leadId,
              email: leadRow?.email ?? null,
              instantlyLeadId: null, // MQL call leads - no Instantly enrollment
            });

            void enrollBookedLeadInOnePagerCampaign({
              id: leadId,
              email: (appointmentEmail || leadRow?.email) ?? null,
              contact_name: `${firstName} ${safeLastName}`.trim() || contactName || null,
              company_name: companyName || null,
            });

            logger.info('ultravox-webhook: appointment booked successfully', {
              leadId,
              formattedTime,
              meetingLink,
            });
          } else {
            // Booking failed
            const errorJson = JSON.stringify({ error: bookingResult.error ?? 'unknown' });

            await updateLeadAfterCall(leadId, {
              status: 'Appointment Booking Failed - Calls',
              attempted_to_book_appointment_for: formattedTime,
              hubspot_appointment_booking_failed_error_details: errorJson,
            });

            if (hubspotVid) {
              try {
                await updateContactProperties(hubspotVid, {
                  outbound_contact_status: 'Appointment Booking Failed',
                });
              } catch (hsErr: unknown) {
                logger.error('ultravox-webhook: HubSpot booking-failed update failed', { leadId, error: getErrorMessage(hsErr) });
              }
            }

            await notifyAppointmentBookingFailed(
              contactName || null,
              leadRow?.email ?? null,
              leadPhone || null,
              leadRow?.company_name ?? null,
              formattedTime,
              'call',
              bookingResult.error ?? 'unknown',
            );

            if (callsDataId) {
              try {
                await supabase.from('calls_data').update({
                  call_status: 'Appointment Booking Failed - Calls',
                  lead_final_status: 'Appointment Booking Errored',
                }).eq('id', callsDataId);
              } catch (cdErr: unknown) {
                logger.error('ultravox-webhook: calls_data booking-failed update failed', { callsDataId, error: getErrorMessage(cdErr) });
              }
            }

            await incrementAnalytics('appointment_booking_failed');

            logger.warn('ultravox-webhook: appointment booking failed', {
              leadId,
              formattedTime,
              error: bookingResult.error,
            });
          }
        } catch (bookErr: unknown) {
          logger.error('ultravox-webhook: appointment booking block threw', {
            leadId,
            error: getErrorMessage(bookErr),
          });
        }
      })();
    }

    // ── increment_lead_processing RPC ──
    try {
      await supabase.rpc('increment_lead_processing', { lead_id: leadId });
    } catch (rpcErr: unknown) {
      logger.warn('ultravox-webhook: increment_lead_processing failed', { leadId, error: getErrorMessage(rpcErr) });
    }

    logger.info('ultravox-webhook: ✔ COMPLETE - full call analysis done', {
      leadId,
      callId,
      pickupType: pickup.type,
      outcome: outcome ?? '(n/a)',
      leadStatus,
      doubleDial,
      transcriptChars: transcript.length,
      durationSeconds: effectiveDuration,
    });
  } catch (error: unknown) {
    logger.error('ultravox-webhook: ✖ FAILED - processing error', {
      leadId,
      callId,
      error: getErrorMessage(error),
    });
  }
}
