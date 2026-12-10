import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { getAiReply } from '../../services/ai';
import { updateContactProperties, getContactByEmail } from '../../services/hubspot';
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
import { bookViaCalCom, resolveBookingLink } from '../../services/cal-com';
import { setBookingLinkSent } from '../../services/booking-link-tracker';
import {
  setNoshowChatbackActive,
  deactivateNoshowChatback,
} from '../../services/noshow-chatback-tracker';
import {
  notifyOwnerEscalation,
  notifyOwnerAppointmentBooked,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { logger } from '../../utils/logger';
import { AI_DISCLOSURE } from '../../config/business';
import { isOptOutEmail } from '../../utils/opt-out';

const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// Set BUSINESS_KNOWLEDGE to your own facts. The default is an unfilled outline.
const BUSINESS_KNOWLEDGE = process.env.BUSINESS_KNOWLEDGE || `${BUSINESS_NAME} is {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses. We help them run smoother operations, {VALUE_PROPOSITION}, and get paid faster — all in one place.
What we offer: {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4} (average {PROOF_POINT}), {SECONDARY_OFFER} with the lowest {PRICING_MODEL} in the industry, {CORE_FEATURE_5} ({CORE_FEATURE_5_EXAMPLES}), {CORE_FEATURE_6} to field inquiries and close deals, and {CORE_FEATURE_7}.
Who we serve: {CUSTOMER_TYPE_A} businesses, {CUSTOMER_TYPE_B} businesses and related operators across {SERVICE_REGION}.`;

// ─── Types ────────────────────────────────────────────────────────────────────

interface InstantlyNoshowPayload {
  event_type?: string;
  email?: string;
  lead_email?: string;
  from_email?: string;
  reply_text?: string;
  reply_text_snippet?: string;
  message?: string;
  body?: string;
  campaign_id?: string;
  eaccount?: string;
  email_account?: string;
  subject?: string;
  [key: string]: unknown;
}

interface NoshowEmailLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  appointment_booked_for: string | null;
  instantly_lead_id: string | null;
  ns_chatback_followup_active: boolean | null;
  booking_link_sent: boolean | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatEmailHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const normalized = escaped.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return normalized
    .split(/\n\n+/)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

// ─── Lead lookup ──────────────────────────────────────────────────────────────

async function findNoshowLeadByEmail(email: string): Promise<NoshowEmailLead | null> {
  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, hubspot_contact_vid, appointment_booked_for, instantly_lead_id, ns_chatback_followup_active, booking_link_sent',
    )
    .eq('email', email)
    .eq('lead_campaign_type', 'Outbound No-Show Campaign')
    .limit(1)
    .single();

  if (error || !data) return null;
  return data as NoshowEmailLead;
}

// ─── Email UUID for threading ─────────────────────────────────────────────────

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

// ─── Send Instantly reply ─────────────────────────────────────────────────────

async function sendInstantlyReply(
  eaccount: string | undefined,
  replyUuid: string | null,
  subject: string,
  bodyText: string,
  apiKey: string,
): Promise<void> {
  if (!replyUuid) return;
  await axios.post(
    'https://api.instantly.ai/api/v2/emails/reply',
    {
      eaccount,
      reply_to_uuid: replyUuid,
      subject,
      body: { html: formatEmailHtml(bodyText), text: bodyText },
    },
    { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
  );
}

// ─── AI prompt builder ────────────────────────────────────────────────────────

function buildNoshowEmailPrompt(lead: NoshowEmailLead, replyText: string, bookingLink: string): string {
  return `You handle email replies for a no-show re-engagement campaign for ${BUSINESS_NAME}, {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses.

Context: This lead previously booked a consultation call with ${BUSINESS_NAME} but did not attend (no-show). We have been following up to re-engage them and help them reschedule. They are now replying to our follow-up email.

Lead name: ${lead.contact_name ?? 'Unknown'}
Company: ${lead.company_name ?? 'Unknown'}

ABOUT ${BUSINESS_NAME} (use this to answer any questions about our services):
${BUSINESS_KNOWLEDGE}
Use only these facts and never invent any. Text still shown in {curly_braces} is not configured, so never repeat it; offer a call instead.
IMPORTANT: If someone asks "what services do you offer?" or "what does ${BUSINESS_NAME} do?" — answer using the above. Do not list generic AI capabilities.

${AI_DISCLOSURE}

ABSOLUTE RULE — NO MARKDOWN IN YOUR REPLY TEXT:
NEVER use asterisks (*), pound signs (#), bold (**text**), italic (*text*), numbered lists, bullet points, or dashes as bullets in the reply text. Plain text and line breaks ONLY. No markdown syntax at all.

Booking link for rescheduling: ${bookingLink}

Return ONLY valid JSON — no markdown, no code blocks:
{
  "tonality": "<one of: appointment | positive | not_interested | stop_messaging | send_to_owner | info_requested | neutral>",
  "reply": "<your complete email reply text in plain text only — no markdown>"
}

Tonality definitions:
- appointment: lead wants to book or reschedule a specific time
- positive: interested but no specific time mentioned
- not_interested: clearly does not want to continue
- stop_messaging: opt-out / unsubscribe request
- send_to_owner: complex objection or escalation needed
- info_requested: asking a specific question about ${BUSINESS_NAME}
- neutral: ambiguous reply

SOUND NATURAL — NOT ROBOTIC: Write naturally and professionally, never stiff or scripted. Acknowledge what the lead said before responding. Natural warm tone. Never start with a cold pitch.
NEVER launch straight into a rescheduling pitch without first acknowledging what the lead said naturally.
NO NAME SIGNATURE: Never sign your name or add any personal closing. A warm close like "Looking forward to connecting!" is fine but never add a name after it.

Keep reply warm, concise (2-4 sentences). Your goal is to get them to rebook the consultation.
If appointment and no specific time given, always include the booking link.

INBOUND REPLY:
${replyText}`;
}

interface NoshowEmailAiResult {
  tonality: string;
  reply: string;
}

async function callNoshowEmailAi(
  lead: NoshowEmailLead,
  replyText: string,
): Promise<NoshowEmailAiResult> {
  const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
  const prompt = buildNoshowEmailPrompt(lead, replyText, bookingLink);
  const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
  const stripped = reply
    .trim()
    .replace(/^```(?:json)?\s*/im, '')
    .replace(/\s*```\s*$/im, '')
    .trim();
  try {
    const parsed = JSON.parse(stripped) as { tonality?: string; reply?: string };
    return {
      tonality: parsed.tonality ?? 'neutral',
      reply: parsed.reply ?? '',
    };
  } catch {
    return { tonality: 'neutral', reply: '' };
  }
}

// ─── Tonality: appointment ────────────────────────────────────────────────────

async function handleAppointmentTonality(
  lead: NoshowEmailLead,
  replyText: string,
  replyUuid: string | null,
  eaccount: string | undefined,
  subject: string,
  apiKey: string,
): Promise<void> {
  const datetimeStr = await extractAppointmentDatetime(replyText);

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ') || firstName;

  if (datetimeStr === 'NO_APPOINTMENT_FOUND') {
    const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
    const linkBody =
      `You can choose a time that suits you here:\n` +
      `${bookingLink}\n\n` +
      `Speak soon.`;
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, linkBody, apiKey);
    } catch (err: unknown) {
      logger.error('instantly-noshow: send booking link failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
    await setBookingLinkSent(lead.id, 'email');
    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Booking Link Sent',
        });
      } catch { /* non-fatal */ }
    }
    logger.info('instantly-noshow: no datetime, sent booking link', { leadId: lead.id });
    return;
  }

  const { formattedTime, standardTime, utcTimestampMs } = parseAppointmentTime(datetimeStr);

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
    const calendarEventId = bookingResult.uid ?? '';

    const meetingId = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';

    const confirmationBody = await generateBookingConfirmationMessage(replyText, formattedTime, 'email');
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, confirmationBody, apiKey);
    } catch (err: unknown) {
      logger.error('instantly-noshow: confirmation send failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }

    await supabase.from('leads').update({
      status: 'Appointment Booked - NoShow Re-Engagement Email',
      outreach_status: 'paused_appointment_booked',
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: standardTime,
      hubspot_meeting_link: meetingLink,
      hubspot_meeting_calendar_event_id: calendarEventId,
      cal_com_booking_uid: calendarEventId,
      hubspot_meeting_id: meetingId,
      appointment_noshow_followup_sequence_active: false,
      ns_chatback_followup_active: false,
    }).eq('id', lead.id);

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booked - NoShow Email',
          appointment_date_and_time: formattedTime,
          custom_meeting_link: meetingLink,
        });
      } catch { /* non-fatal */ }
    }

    await triggerAttendanceManagement({
      leadId: lead.id,
      appointmentAt: standardTime,
      phoneNumber: lead.phone ?? '',
      firstName,
      lastName,
      hubspotMeetingId: meetingId,
      hubspotContactId: lead.hubspot_contact_vid ?? '',
    });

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

    await stopAllSequencesForAppointment({
      leadId: lead.id,
      email: lead.email,
      instantlyLeadId: lead.instantly_lead_id ?? null,
    });

    logger.info('instantly-noshow: appointment booked', {
      leadId: lead.id, formattedTime, meetingLink,
    });
  } else {
    const errorDetails = bookingResult.error ?? 'unknown';
    const errorBody = await generateBookingErrorMessage(replyText, 'email');
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, errorBody, apiKey);
    } catch { /* non-fatal */ }

    await supabase.from('leads').update({
      status: 'Appointment Booking Failed - NoShow Email',
      attempted_to_book_appointment_for: formattedTime,
      hubspot_appointment_booking_failed_error_details: JSON.stringify({ error: errorDetails }),
    }).eq('id', lead.id);

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booking Failed - NoShow Email',
        });
      } catch { /* non-fatal */ }
    }

    await notifyAppointmentBookingFailed(
      lead.contact_name ?? null,
      lead.email ?? null,
      lead.phone ?? null,
      lead.company_name ?? null,
      formattedTime,
      'email',
      errorDetails,
    );

    logger.warn('instantly-noshow: booking failed', {
      leadId: lead.id, formattedTime, error: errorDetails,
    });
  }
}

// ─── Tonality: stop messaging ─────────────────────────────────────────────────

async function handleStopMessagingTonality(lead: NoshowEmailLead, apiKey: string): Promise<void> {
  if (lead.instantly_lead_id) {
    try {
      await axios.patch(
        `https://api.instantly.ai/api/v2/leads/${lead.instantly_lead_id}`,
        { pl_status: 2 },
        { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 },
      );
    } catch (err: unknown) {
      logger.error('instantly-noshow: Instantly pause failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  }
  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Opted Out',
      });
    } catch { /* non-fatal */ }
  }
  await supabase.from('leads').update({
    outreach_status: 'opted_out',
    ns_chatback_followup_active: false,
  }).eq('id', lead.id);
}

// ─── Tonality router ──────────────────────────────────────────────────────────

const TONALITY_HUBSPOT_STATUS: Record<string, string> = {
  appointment:     'Appointment Booked - NoShow Email',
  positive:        'NoShow Email - Positive Response',
  not_interested:  'Not Interested',
  stop_messaging:  'Opted Out',
  send_to_owner:    'Escalated to Owner',
  info_requested:  'Info Requested',
  neutral:         'NoShow Email - Replied',
};

const TERMINAL_TONALITIES = new Set(['not_interested', 'stop_messaging']);

async function routeTonality(
  lead: NoshowEmailLead,
  replyText: string,
  aiResult: NoshowEmailAiResult,
  apiKey: string,
  replyUuid: string | null,
  eaccount: string | undefined,
  subject: string,
): Promise<void> {
  const { tonality } = aiResult;

  switch (tonality) {
    case 'appointment':
      await handleAppointmentTonality(lead, replyText, replyUuid, eaccount, subject, apiKey);
      break;

    case 'send_to_owner':
      await notifyOwnerEscalation(
        'email',
        lead.contact_name ?? null,
        lead.email ?? null,
        lead.phone ?? null,
        lead.company_name ?? null,
        replyText,
        aiResult.reply,
      );
      break;

    case 'stop_messaging':
      await handleStopMessagingTonality(lead, apiKey);
      break;

    default:
      break;
  }

  // HubSpot status update
  if (lead.hubspot_contact_vid) {
    const hsStatus = TONALITY_HUBSPOT_STATUS[tonality] ?? 'NoShow Email - Replied';
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: hsStatus,
      });
    } catch { /* non-fatal */ }
  }
}

// ─── Main processor ───────────────────────────────────────────────────────────

async function processNoshowEmailReply(
  leadEmail: string,
  replyText: string,
  campaignId: string | undefined,
  rawBody: Record<string, unknown>,
): Promise<void> {
  // 1. Find lead - must be tagged as no-show campaign
  let lead = await findNoshowLeadByEmail(leadEmail);

  if (!lead) {
    // Fallback: try HubSpot VID lookup then look for any noshow lead
    try {
      const hsContact = await getContactByEmail(leadEmail);
      if (hsContact?.id) {
        const { data } = await supabase
          .from('leads')
          .select(
            'id, contact_name, email, phone, company_name, hubspot_contact_vid, appointment_booked_for, instantly_lead_id, ns_chatback_followup_active, booking_link_sent',
          )
          .eq('hubspot_contact_vid', hsContact.id)
          .eq('lead_campaign_type', 'Outbound No-Show Campaign')
          .limit(1)
          .single();
        lead = data as NoshowEmailLead | null;
      }
    } catch { /* non-fatal */ }
  }

  if (!lead) {
    logger.warn('instantly-noshow: no noshow lead found for email', { leadEmail });
    return;
  }

  // Opt-out comes first, before any booking check or AI call.
  if (isOptOutEmail(replyText)) {
    await handleStopMessagingTonality(lead, process.env.INSTANTLY_API_KEY ?? '');
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('instantly-noshow: lead has future appointment, skipping', {
      leadId: lead.id,
      appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  logger.info('instantly-noshow: processing reply', { leadId: lead.id, campaignId });

  // 2. Deactivate noshow chatback cadence - lead has replied
  await deactivateNoshowChatback(lead.id).catch((err: unknown) => {
    logger.error('instantly-noshow: deactivateNoshowChatback failed', {
      leadId: lead!.id, error: getErrorMessage(err),
    });
  });

  // 3. Resolve HubSpot VID if missing
  if (!lead.hubspot_contact_vid && lead.email) {
    try {
      const contact = await getContactByEmail(lead.email);
      if (contact?.id) lead.hubspot_contact_vid = contact.id;
    } catch { /* non-fatal */ }
  }

  // 4. Build AI reply
  let aiResult: NoshowEmailAiResult = { tonality: 'neutral', reply: '' };
  try {
    aiResult = await callNoshowEmailAi(lead, replyText);
    logger.info('instantly-noshow: AI classified', {
      leadId: lead.id, tonality: aiResult.tonality,
    });
  } catch (err: unknown) {
    logger.error('instantly-noshow: AI call failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
    aiResult = { tonality: 'send_to_owner', reply: '' };
  }

  const apiKey = process.env.INSTANTLY_API_KEY ?? '';
  const eaccount = (rawBody['email_account'] as string | undefined) ??
    (rawBody['eaccount'] as string | undefined);
  const subject = (rawBody['subject'] as string | undefined) ?? '';
  const usedCampaignId = campaignId ?? process.env.NOSHOW_INSTANTLY_CAMPAIGN_ID ?? '';

  // 5. Fetch email UUID for threading
  let replyUuid: string | null = null;
  if (apiKey && usedCampaignId) {
    replyUuid = await fetchLatestEmailUuid(usedCampaignId, leadEmail, apiKey);
  }

  // 6. Send AI reply (skip terminal tonalities and appointment - handled in routeTonality)
  if (
    apiKey &&
    aiResult.reply &&
    !TERMINAL_TONALITIES.has(aiResult.tonality) &&
    aiResult.tonality !== 'appointment'
  ) {
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, aiResult.reply, apiKey);
      logger.info('instantly-noshow: reply sent', { leadId: lead.id });

      // Activate noshow chatback SMS cadence after outbound email reply
      await setNoshowChatbackActive(lead.id).catch((err: unknown) => {
        logger.error('instantly-noshow: setNoshowChatbackActive failed', {
          leadId: lead!.id, error: getErrorMessage(err),
        });
      });
    } catch (err: unknown) {
      logger.error('instantly-noshow: Instantly reply failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  }

  // 7. Route tonality
  await routeTonality(lead, replyText, aiResult, apiKey, replyUuid, eaccount, subject);

  // 8. Cross-channel pause: email reply stops noshow SMS/call scheduler
  if (!TERMINAL_TONALITIES.has(aiResult.tonality)) {
    const { error: pauseErr } = await supabase
      .from('leads')
      .update({ outreach_status: 'completed' })
      .eq('id', lead.id)
      .neq('outreach_status', 'paused_appointment_booked');
    if (pauseErr) {
      logger.error('instantly-noshow: cross-channel outreach_status update failed', {
        leadId: lead.id, error: String(pauseErr),
      });
    }
  }

  logger.info('instantly-noshow: processing complete', {
    leadId: lead.id, tonality: aiResult.tonality,
  });
}

// ─── Webhook entry point ──────────────────────────────────────────────────────

export async function handleInstantlyNoshowWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  res.status(200).json({ received: true });

  const payload = req.body as InstantlyNoshowPayload;
  const eventType = payload.event_type ?? '';

  logger.debug('instantly-noshow: event received', { eventType });

  // Only process reply events - tracking events go to /webhooks/instantly-email-events
  if (eventType !== 'reply_received' && eventType !== 'email.reply') {
    logger.debug('instantly-noshow: ignoring non-reply event', { eventType });
    return;
  }

  const leadEmail =
    payload.from_email ??
    payload.lead_email ??
    payload.email ??
    '';

  if (!leadEmail) {
    logger.warn('instantly-noshow: no email in payload');
    return;
  }

  const replyText =
    payload.reply_text ??
    payload.reply_text_snippet ??
    payload.message ??
    payload.body ??
    '';

  const campaignId = payload.campaign_id;

  try {
    await processNoshowEmailReply(leadEmail, replyText, campaignId, req.body as Record<string, unknown>);
  } catch (error: unknown) {
    logger.error('instantly-noshow: unhandled error', {
      leadEmail, error: getErrorMessage(error),
    });
  }
}
