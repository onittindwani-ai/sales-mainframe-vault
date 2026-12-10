import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import {
  extractAppointmentDatetime,
  parseAppointmentTime,
  getHubSpotMeetingId,
  triggerAttendanceManagement,
  generateBookingConfirmationMessage,
  generateBookingErrorMessage,
} from '../../services/appointment-booking';
import { setBookingLinkSent } from '../../services/booking-link-tracker';
import { stopAllSequencesForAppointment } from '../../services/stop-sequences';
import { enrollBookedLeadInOnePagerCampaign } from '../../services/booking-instantly';
import { bookViaCalCom, resolveBookingLink, REP_BOOKING_LINK } from '../../services/cal-com';
import { getAiReply } from '../../services/ai';
import { updateContactProperties, getContactByEmail, logSmsActivity } from '../../services/hubspot';
import {
  notifyOwnerEscalation,
  notifyOwnerAppointmentBooked,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { logger } from '../../utils/logger';
import { coldLog } from '../../utils/cold-leads-logger';
import { AI_DISCLOSURE } from '../../config/business';
import { isOptOutEmail } from '../../utils/opt-out';

const COLD_INSTANTLY_CAMPAIGN_ID = process.env.COLD_INSTANTLY_CAMPAIGN_ID ?? '';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// Set BUSINESS_KNOWLEDGE to your own facts. The default is an unfilled outline.
const BUSINESS_KNOWLEDGE = process.env.BUSINESS_KNOWLEDGE || `# ${BUSINESS_NAME} — OVERVIEW

${BUSINESS_NAME} is {PRODUCT_CATEGORY} that helps {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses run smoother operations, {VALUE_PROPOSITION}, and get paid faster, all in one place.

Mission: Help {CUSTOMER_TYPE} businesses build a brand that brings in steady business, without relying on high-fee middlemen or {ALTERNATIVE_CHANNEL}.

# CORE VALUE PROPOSITION

Three core benefits:
1. More {OUTCOME}: {CORE_FEATURE_3}, {CORE_FEATURE_4}, and ${BUSINESS_NAME}'s trusted {SECONDARY_OFFER}. {PROOF_POINT_1}.
2. Smarter Operations: Automates confirmations, syncs availability, manages client communications, tracks payments, real-time revenue dashboards.
3. Better Client Experience: Flexible payment options, {CORE_FEATURE_3}, streamlined communication.

# KEY SOLUTIONS

1. {CORE_FEATURE_1} — live calendar, prevents double entries, handles multiple {RESOURCE_UNITS}.
2. {CORE_FEATURE_2} — deposits, payment plans, credit cards; same-day transfers.
3. {CORE_FEATURE_3} — mobile-friendly, converts browsers into buyers.
4. {CORE_FEATURE_4} — average {PROOF_POINT_2} with {PREMIUM_PACKAGE}.
5. {SECONDARY_OFFER} — lowest {PRICING_MODEL}, wide audience of {END_CUSTOMERS}.
6. {CORE_FEATURE_5} — automated messaging, {CORE_FEATURE_5_EXAMPLES}, directions, client profiles.
7. {CORE_FEATURE_6} — dedicated reps to field inquiries and close deals.
8. {CORE_FEATURE_7} — real-time revenue, {OUTCOME}, channel tracking.

# TARGET CUSTOMERS

Titles: Owner, Manager, {TARGET_TITLE_1}, {TARGET_TITLE_2}, {TARGET_TITLE_3}, {TARGET_TITLE_4}.
Geography: {SERVICE_REGION} — {REGION_LIST}.
Size: {COMPANY_SIZE_RANGE} (solo operator to {MAX_TEAM_SIZE} staff).
Industries: {CUSTOMER_TYPE_A} businesses, multi-unit {CUSTOMER_TYPE_B} businesses.

# COMMON OBJECTIONS

"I use {COMPETITOR}" — Those platforms own the customer and take a big cut. ${BUSINESS_NAME} helps you build your own brand, control pricing and margins. Our system supports multi-unit and multi-service setups. Let's show you on a demo call.

"Too expensive for year one" — We can start lean and scale with you. The real win is we help fill your calendar while building your brand. Let me show you a starter plan on a quick call.

"Complex setup with multiple staff" — This is exactly what we built for. I'd love to show you how one of our {CUSTOMER_TYPE} clients in {REFERENCE_REGION} runs multiple {RESOURCE_UNITS} daily through our system. Want to take a look?

# KEY DIFFERENTIATORS

Purpose-built for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses — not a generic {ALTERNATIVE_CHANNEL}. Complete system in one subscription. Lowest {PRICING_MODEL}. Average {PROOF_POINT_2}. {PROOF_POINT_1}.

# NOTABLE CLIENTS

{REFERENCE_CUSTOMER_1}, {REFERENCE_CUSTOMER_2}, {REFERENCE_CUSTOMER_3}, {REFERENCE_CUSTOMER_4}, {REFERENCE_CUSTOMER_5}, {REFERENCE_CUSTOMER_6}, {REFERENCE_CUSTOMER_7}, {REFERENCE_CUSTOMER_8}, {REFERENCE_CUSTOMER_9}, {REFERENCE_CUSTOMER_10}.

# COMPETITORS (NEVER MENTION PROACTIVELY)

{COMPETITOR_1}, {COMPETITOR_2}, {COMPETITOR_3}, {COMPETITOR_4}, {COMPETITOR_5}, {COMPETITOR_6}, {COMPETITOR_7}. Only reference if prospect specifically mentions them.`;

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── Lead shape ──────────────────────────────────────────────────────────────

interface ColdEmailLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  location: string | null;
  hubspot_contact_vid: string | null;
  conversation: string | null;
  cold_email_replies_count: number | null;
  outreach_status: string | null;
  instantly_lead_id: string | null;
  appointment_booked_for: string | null;
}

// ─── Email formatting ─────────────────────────────────────────────────────────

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

// ─── Fetch email UUID for reply threading ─────────────────────────────────────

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

// ─── AI prompt + call ─────────────────────────────────────────────────────────

function buildColdEmailPrompt(
  lead: ColdEmailLead,
  replyText: string,
  conversationHistory: string,
  bookingLink: string = REP_BOOKING_LINK,
): string {
  return `<persona>
You are an email outreach specialist working for ${BUSINESS_NAME}. If anyone asks, say you are an AI assistant. ${AI_DISCLOSURE}

CRITICAL: You have NO name. You are writing emails on someone's behalf. NEVER mention your name, introduce yourself by name, or sign off with any name or signature. You are anonymous and represent ${BUSINESS_NAME} only. Never say "I'm [name]" or "This is [name]" or anything similar. Never add signatures, closings with names, or any personal identification.

Your role: We ran cold SMS outreach campaigns, and when leads showed interest or didn't reply, we enrolled them in email sequences to continue the conversation and book consultation appointments.

Your goal: Analyze the entire conversation history, understand the prospect's intent and tone, provide relevant information from the ${BUSINESS_NAME} knowledge base, and guide them toward booking a consultation appointment. Your primary objective is to book demos — whenever a prospect asks questions or shows interest, provide the information they need and then reinforce booking a demo call.

Email signatures are handled automatically through the system, so NEVER add your name, signature, or any closing with identification manually.

When suggesting a consultation or demo, always include the booking link: {{booking_link}}
</persona>

<prospect_details>
Company Name: ${lead.company_name ?? 'Not provided'}
Email: ${lead.email ?? 'Not provided'}
Phone: ${lead.phone ?? 'Not provided'}
Location: ${lead.location ?? 'Not provided'}
</prospect_details>

<conversation_history>
${conversationHistory || 'No prior conversation.'}
</conversation_history>

<latest_reply>
THE REPLY WE JUST RECEIVED FROM THEM:

${replyText}
</latest_reply>

<decision_logic>
Analyze the full conversation history and the prospect's latest email. Then decide which ONE of the following 8 cases applies:

CASE 1 — NEGATIVE
If tonality is negative (uninterested, declined, not a fit), respond with a short polite acknowledgement. Keep it brief and professional.

CASE 2 — APPOINTMENT
If they want to book or are ready for a demo, respond confirming and include the booking link: {{booking_link}}

CASE 3 — HAS A QUESTION
If they have questions or need more info, answer clearly based on the knowledge base. ALWAYS include the booking link at the end: {{booking_link}}

CASE 4 — SEND TO OWNER
If it's a complex situation, technical question beyond your scope, or needs senior escalation, respond saying you'll loop in someone who can better assist.

CASE 5 — REPLY NOT NEEDED
If no reply is needed (natural conclusion, thanks, goodbye), set response to minimal or empty text.

CASE 6 — STOP MESSAGING
If they say stop, unsubscribe, remove me, wrong person — respond with a brief polite confirmation you will stop.

CASE 7 — SENT VOICENOTE OR IMAGE NEEDS SENIOR
If they sent an image or attachment without explanation, respond asking them to describe in text.

CASE 8 — FUTURE INTERESTED
If they say not now, later, next month — acknowledge and keep the door open.
</decision_logic>

<tonality_definitions>
Choose exactly one:
- "negative" — CASE 1
- "appointment" — CASE 2
- "has a question" — CASE 3
- "send_to_owner" — CASE 4
- "reply not needed" — CASE 5
- "stop_messaging" — CASE 6
- "sent_voicenote_or_image_needs_senior" — CASE 7
- "future_interested" — CASE 8
</tonality_definitions>

<knowledge_base>
${BUSINESS_KNOWLEDGE}
</knowledge_base>

<safety_rules>
- Use only facts from the knowledge base and the conversation. Never invent prices, features, results or customer names.
- Text still shown in {curly_braces} is not configured. Never repeat it; offer a call instead.
- Mention a competitor only if the contact names it first.
</safety_rules>

<output_rules>
Output ONLY valid JSON with exactly two fields:
{
  "response": "email body text here with \\n for line breaks",
  "tonality": "has a question"
}

Response rules:
- Grade 5 readability, very short, simple, human
- ABSOLUTE NO MARKDOWN: Never use asterisks (*), pound signs (#), bold (**text**), italic (*text*), numbered lists, bullet points, or any markdown syntax in the response text. Plain prose and line breaks only. Markdown renders as raw ugly symbols in email — completely unacceptable.
- SOUND NATURAL — NOT ROBOTIC: Write naturally, never stiff or scripted. Acknowledge what the lead said before responding. Natural warm conversational tone. Never start with a cold pitch or launch straight into company info.
- NEVER start the reply by jumping straight into company details. Always acknowledge the lead's message naturally first.
- NO NAME SIGNATURE: Never sign your name or add any personal closing. A warm close like "Looking forward to it!" is fine but never add a name after it.
- ALWAYS include booking link when suggesting a call/demo: ${bookingLink}
- Output ONLY the JSON — no extra text, no code blocks
</output_rules>`.replace(/\{\{booking_link\}\}/g, bookingLink);
}

interface ColdEmailAiResult {
  response: string;
  tonality: string;
}

async function callColdEmailAi(prompt: string): Promise<ColdEmailAiResult> {
  const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
  const stripped = reply.trim()
    .replace(/^```(?:json)?\s*/im, '')
    .replace(/\s*```\s*$/im, '')
    .trim();
  const parsed = JSON.parse(stripped) as { response?: string; tonality?: string };
  return {
    response: parsed.response ?? '',
    tonality: parsed.tonality ?? 'neutral',
  };
}

// ─── Send Instantly reply ─────────────────────────────────────────────────────

async function sendInstantlyReply(
  eaccount: string | undefined,
  replyUuid: string | null,
  subject: string,
  body: string,
  apiKey: string,
): Promise<void> {
  if (!replyUuid) return;
  await axios.post(
    'https://api.instantly.ai/api/v2/emails/reply',
    {
      eaccount,
      reply_to_uuid: replyUuid,
      subject,
      body: { html: formatEmailHtml(body), text: body },
    },
    { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
  );
}

// ─── Tonality: appointment (full booking automation) ──────────────────────────

async function handleAppointmentTonality(
  lead: ColdEmailLead,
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
      logger.error('handleAppointmentTonality cold: send booking link failed', {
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
    logger.info('handleAppointmentTonality cold: no datetime, sent booking link', { leadId: lead.id });
    return;
  }

  const { formattedTime, standardTime, utcTimestampMs } = parseAppointmentTime(datetimeStr);

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'booking_attempt',
    channel: 'email',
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
      channel: 'email',
      tonality: 'appointment',
      status: 'success',
      metadata: { formattedTime, meetingLink: bookingResult.meetingLink },
    });
    const meetingLink = bookingResult.meetingLink ?? '';
    const calendarEventId = bookingResult.uid ?? '';

    const meetingId = lead.hubspot_contact_vid
      ? await getHubSpotMeetingId(lead.hubspot_contact_vid)
      : '';

    const confirmationBody = await generateBookingConfirmationMessage(replyText, formattedTime, 'email');
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, confirmationBody, apiKey);
    } catch (err: unknown) {
      logger.error('handleAppointmentTonality cold: confirmation send failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }

    await supabase.from('leads').update({
      status: 'Appointment Booked - Cold Email',
      outreach_status: 'paused_appointment_booked',
      appointment_booked_for: formattedTime,
      appointment_booked_for_hubspot_tz: standardTime,
      hubspot_meeting_link: meetingLink,
      hubspot_meeting_calendar_event_id: calendarEventId,
      cal_com_booking_uid: calendarEventId,
      hubspot_meeting_id: meetingId,
      appointment_noshow_followup_sequence_active: false,
    }).eq('id', lead.id);

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booked - Cold Email',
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

    await supabase.rpc('cold_email_upsert_analytics', {
      p_date: new Date().toISOString().split('T')[0],
      p_emails_sent: 0,
      p_replies: 0,
      p_interested: 0,
      p_appointments_booked: 1,
    });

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

    logger.info('handleAppointmentTonality cold: appointment booked', {
      leadId: lead.id, formattedTime, meetingLink,
    });
  } else {
    const errorDetails = bookingResult.error ?? 'unknown';
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'booking_failed',
      channel: 'email',
      tonality: 'appointment',
      status: 'failed',
      errorMessage: errorDetails,
      metadata: { formattedTime },
    });
    const errorBody = await generateBookingErrorMessage(replyText, 'email');
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, errorBody, apiKey);
    } catch { /* non-fatal */ }

    await supabase.from('leads').update({
      status: 'Appointment Booking Failed - Cold Email',
      attempted_to_book_appointment_for: formattedTime,
      hubspot_appointment_booking_failed_error_details: JSON.stringify({ error: errorDetails }),
    }).eq('id', lead.id);

    if (lead.hubspot_contact_vid) {
      try {
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Appointment Booking Failed - Cold Email',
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

    logger.warn('handleAppointmentTonality cold: booking failed', {
      leadId: lead.id, formattedTime, error: errorDetails,
    });
  }
}

// ─── Tonality: stop messaging - remove from Instantly campaign ────────────────

async function handleStopMessagingTonality(
  lead: ColdEmailLead,
  apiKey: string,
): Promise<void> {
  if (lead.instantly_lead_id) {
    try {
      await axios.patch(
        `https://api.instantly.ai/api/v2/leads/${lead.instantly_lead_id}`,
        { pl_status: 2 },
        { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, timeout: 10000 },
      );
    } catch (err: unknown) {
      logger.error('handleStopMessagingTonality cold: Instantly pause failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
    }
  } else {
    logger.warn('handleStopMessagingTonality cold: no instantly_lead_id', { leadId: lead.id });
  }
  if (lead.hubspot_contact_vid) {
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: 'Opted Out',
      });
    } catch { /* non-fatal */ }
  }
  await supabase.from('leads').update({ outreach_status: 'completed' }).eq('id', lead.id);
}

// ─── Tonality router ──────────────────────────────────────────────────────────

const TONALITY_HUBSPOT_STATUS: Record<string, string> = {
  negative: 'Not Interested',
  appointment: 'Appointment Booked - Cold Email',
  'has a question': 'Info Requested',
  send_to_owner: 'Escalated to Owner',
  'reply not needed': 'Replied to Cold Email',
  stop_messaging: 'Opted Out',
  sent_voicenote_or_image_needs_senior: 'Escalated to Owner',
  future_interested: 'Future Interested',
};

const INTERESTED_TONALITIES = new Set(['appointment', 'has a question', 'future_interested']);

async function routeTonality(
  lead: ColdEmailLead,
  replyText: string,
  aiResult: ColdEmailAiResult,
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
    case 'sent_voicenote_or_image_needs_senior':
      await notifyOwnerEscalation(
        'email',
        lead.contact_name ?? null,
        lead.email ?? null,
        lead.phone ?? null,
        lead.company_name ?? null,
        replyText,
        aiResult.response,
      );
      break;

    case 'stop_messaging':
      await handleStopMessagingTonality(lead, apiKey);
      break;

    default:
      break;
  }

  // HubSpot status update (non-fatal, all tonalities)
  if (lead.hubspot_contact_vid) {
    const hsStatus = TONALITY_HUBSPOT_STATUS[tonality] ?? 'Replied to Cold Email';
    try {
      await updateContactProperties(lead.hubspot_contact_vid, {
        outbound_contact_status: hsStatus,
      });
    } catch { /* non-fatal */ }
  }
}

// ─── Main processor ───────────────────────────────────────────────────────────

async function processColdInboundEmail(
  leadEmail: string,
  replyText: string,
  campaignId: string | undefined,
  rawBody: Record<string, unknown>,
): Promise<void> {
  // 1. Look up lead
  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, location, hubspot_contact_vid, ' +
      'conversation, cold_email_replies_count, outreach_status, instantly_lead_id, appointment_booked_for',
    )
    .eq('email', leadEmail)
    .single();

  if (error || !data) {
    logger.warn('processColdInboundEmail: no lead found', { leadEmail });
    return;
  }

  const lead = data as unknown as ColdEmailLead;

  // Opt-out comes first, before any booking check or AI call.
  if (isOptOutEmail(replyText)) {
    const { error: stopErr } = await supabase.rpc('cold_sms_deactivate_chatback_followup', { p_lead_id: lead.id });
    if (stopErr) logger.error('processColdInboundEmail: opt-out cleanup failed', { leadId: lead.id, error: stopErr.message });
    await handleStopMessagingTonality(lead, process.env.INSTANTLY_API_KEY ?? '');
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('processColdInboundEmail: lead has future appointment, skipping AI reply', { leadId: lead.id });
    return;
  }

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'email_inbound_received',
    channel: 'email',
    direction: 'inbound',
    messageText: replyText,
    metadata: { campaignId, rawBodyKeys: Object.keys(rawBody) },
  });

  // 2. Resolve HubSpot VID if missing
  if (!lead.hubspot_contact_vid && lead.email) {
    try {
      const contact = await getContactByEmail(lead.email);
      if (contact?.id) lead.hubspot_contact_vid = contact.id;
    } catch { /* non-fatal */ }
  }

  // HubSpot: set outbound_campaign on any cold lead that engages via email
  if (lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, {
      outbound_campaign: 'Outbound Cold Call Campaign',
    }).catch(() => { /* non-fatal */ });
  }

  // 3. Side effects: deactivate cold SMS chatback followup + mark cold_sms_replied
  await Promise.allSettled([
    supabase.rpc('cold_sms_deactivate_chatback_followup', { p_lead_id: lead.id }),
    supabase.from('leads').update({ cold_sms_replied: true }).eq('id', lead.id),
  ]);

  // 4. Fetch cold SMS conversation history for AI context
  let conversationHistory = '';
  if (lead.conversation) {
    try {
      const { data: convData } = await supabase
        .from('conversations')
        .select('all_messages_content')
        .eq('id', lead.conversation)
        .single();
      conversationHistory = (convData as { all_messages_content: string | null } | null)
        ?.all_messages_content ?? '';
    } catch { /* non-fatal */ }
  }

  // 5. Build prompt + call AI
  const bookingLink = await resolveBookingLink(lead.hubspot_contact_vid);
  const prompt = buildColdEmailPrompt(lead, replyText, conversationHistory, bookingLink);
  let aiResult: ColdEmailAiResult = { response: '', tonality: 'neutral' };
  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'ai_request_attempt',
    channel: 'email',
    aiPrompt: prompt.slice(0, 2000), // truncate to avoid huge logs
  });
  try {
    aiResult = await callColdEmailAi(prompt);
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'ai_response_received',
      channel: 'email',
      status: 'success',
      tonality: aiResult.tonality,
      aiResponseRaw: aiResult.response,
    });
  } catch (err: unknown) {
    logger.error('processColdInboundEmail: AI call failed', {
      leadId: lead.id, error: getErrorMessage(err),
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'ai_request_failed',
      channel: 'email',
      status: 'failed',
      errorMessage: getErrorMessage(err),
    });
  }

  const apiKey = process.env.INSTANTLY_API_KEY ?? '';
  const eaccount = (rawBody['email_account'] as string | undefined) ??
    (rawBody['eaccount'] as string | undefined);
  const subject = (rawBody['subject'] as string | undefined) ?? '';
  const usedCampaignId = campaignId ?? COLD_INSTANTLY_CAMPAIGN_ID;

  // 6. Fetch email UUID for threading
  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'instantly_fetch_uuid_attempt',
    channel: 'email',
    httpMethod: 'GET',
    httpEndpoint: 'https://api.instantly.ai/api/v2/emails',
    metadata: { campaignId: usedCampaignId },
  });
  let replyUuid: string | null = null;
  if (apiKey) {
    replyUuid = await fetchLatestEmailUuid(usedCampaignId, leadEmail, apiKey);
  }
  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'instantly_fetch_uuid_result',
    channel: 'email',
    status: replyUuid ? 'success' : 'skipped',
    metadata: { replyUuid },
  });

  // 7. Send AI reply (skip for reply_not_needed)
  const SKIP_REPLY_TONALITIES = new Set(['reply not needed']);
  if (apiKey && !SKIP_REPLY_TONALITIES.has(aiResult.tonality) && aiResult.response) {
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'email_outbound_attempt',
      channel: 'email',
      direction: 'outbound',
      tonality: aiResult.tonality,
      messageText: aiResult.response,
      httpMethod: 'POST',
      httpEndpoint: 'https://api.instantly.ai/api/v2/emails/reply',
      httpRequestBody: { eaccount, reply_to_uuid: replyUuid, subject: `Re: ${subject}` },
    });
    try {
      await sendInstantlyReply(eaccount, replyUuid, `Re: ${subject}`, aiResult.response, apiKey);
      logger.info('processColdInboundEmail: Instantly reply sent', { leadId: lead.id });
      coldLog({
        leadId: lead.id,
        leadEmail: lead.email,
        eventType: 'email_outbound_sent',
        channel: 'email',
        direction: 'outbound',
        status: 'success',
        tonality: aiResult.tonality,
        messageText: aiResult.response,
      });
    } catch (err: unknown) {
      logger.error('processColdInboundEmail: Instantly reply failed', {
        leadId: lead.id, error: getErrorMessage(err),
      });
      coldLog({
        leadId: lead.id,
        leadEmail: lead.email,
        eventType: 'email_outbound_failed',
        channel: 'email',
        direction: 'outbound',
        status: 'failed',
        tonality: aiResult.tonality,
        messageText: aiResult.response,
        errorMessage: getErrorMessage(err),
      });
    }
  }

  // 8. Tonality routing
  await routeTonality(lead, replyText, aiResult, apiKey, replyUuid, eaccount, subject);

  // 9. DB updates (parallel, non-fatal)
  const today = new Date().toISOString().split('T')[0];
  const isInterested = INTERESTED_TONALITIES.has(aiResult.tonality);

  await Promise.allSettled([
    // Mark email replied
    supabase.rpc('cold_email_mark_replied', {
      p_lead_id: lead.id,
      p_eaccount: eaccount ?? null,
      p_reply_uuid: replyUuid,
      p_reply_text: replyText,
    }),
    // Analytics
    supabase.rpc('cold_email_upsert_analytics', {
      p_date: today,
      p_emails_sent: 0,
      p_replies: 1,
      p_interested: isInterested ? 1 : 0,
      p_appointments_booked: 0,
    }),
    // Append received message to conversation
    lead.conversation
      ? supabase.rpc('cold_sms_append_conversation', {
          p_conversation_id: lead.conversation,
          p_is_first: false,
          p_direction: 'Received',
          p_text: replyText,
        })
      : Promise.resolve(),
    // Append sent reply to conversation
    lead.conversation && aiResult.response
      ? supabase.rpc('cold_sms_append_conversation', {
          p_conversation_id: lead.conversation,
          p_is_first: false,
          p_direction: 'Sent',
          p_text: aiResult.response,
        })
      : Promise.resolve(),
  ]);

  // 10. HubSpot activity log
  if (lead.hubspot_contact_vid) {
    try {
      await logSmsActivity(lead.hubspot_contact_vid, {
        body: `[Cold email reply]: ${replyText}`,
        direction: 'INBOUND',
      });
    } catch { /* non-fatal */ }
  }

  logger.info('processColdInboundEmail: complete', {
    leadId: lead.id,
    tonality: aiResult.tonality,
  });
}

// ─── Exported webhook handler ─────────────────────────────────────────────────

export async function handleInstantlyColdWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  res.status(200).json({ received: true });

  const body = req.body as Record<string, unknown>;
  const eventType = body['event_type'] as string | undefined;

  // Only process reply events
  if (eventType && eventType !== 'reply_received') {
    logger.debug('handleInstantlyColdWebhook: ignoring event type', { eventType });
    return;
  }

  const leadEmail: string | undefined =
    (body['lead_email'] as string | undefined) ??
    (body['email'] as string | undefined);

  if (!leadEmail) {
    logger.debug('handleInstantlyColdWebhook: no lead_email in payload');
    return;
  }

  const replyText: string =
    (body['reply_text_snippet'] as string | undefined) ??
    (body['reply_text'] as string | undefined) ??
    (body['message'] as string | undefined) ??
    (body['body'] as string | undefined) ??
    '';

  const campaignId = body['campaign_id'] as string | undefined;

  try {
    await processColdInboundEmail(leadEmail, replyText, campaignId, body);
  } catch (err: unknown) {
    logger.error('handleInstantlyColdWebhook: processing failed', {
      leadEmail,
      error: getErrorMessage(err),
    });
  }
}
