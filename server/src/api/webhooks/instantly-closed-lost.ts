import { Request, Response } from 'express';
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
} from '../../services/appointment-booking';
import { bookViaCalCom, REP_BOOKING_LINK } from '../../services/cal-com';
import {
  notifyOwnerEscalation,
  notifyOwnerAppointmentBooked,
  notifyAppointmentBookingFailed,
} from '../../utils/notifications';
import { insertClosedLostLog } from '../../db/closed-lost-logs';
import { logger } from '../../utils/logger';
import { AI_DISCLOSURE } from '../../config/business';
import { isOptOutEmail } from '../../utils/opt-out';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';

// Set BUSINESS_KNOWLEDGE to your own facts. The default is an unfilled outline.
const BUSINESS_KNOWLEDGE = process.env.BUSINESS_KNOWLEDGE || `${BUSINESS_NAME} is {PRODUCT_CATEGORY} built for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses. We help them run smoother operations, {VALUE_PROPOSITION}, and get paid faster — all in one place.
What we offer: {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4} (average {PROOF_POINT}), {SECONDARY_OFFER} with the lowest {PRICING_MODEL} in the industry, {CORE_FEATURE_5} ({CORE_FEATURE_5_EXAMPLES}), {CORE_FEATURE_6} to field inquiries and close deals, and {CORE_FEATURE_7}.
Who we serve: {CUSTOMER_TYPE_A} businesses, {CUSTOMER_TYPE_B} businesses and related operators across {SERVICE_REGION}.`;

// ── Types ─────────────────────────────────────────────────────────────────────

interface InstantlyEventPayload {
  event_type?: string;
  email?: string;
  reply_text?: string;
  from_email?: string;
  campaign_id?: string;
  [key: string]: unknown;
}

interface ClosedLostEmailLead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  appointment_booked_for: string | null;
}

// ── Lead lookup ───────────────────────────────────────────────────────────────

async function findClosedLostLeadByEmail(
  email: string,
): Promise<ClosedLostEmailLead | null> {
  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, email, phone, company_name, hubspot_contact_vid, appointment_booked_for')
    .eq('email', email)
    .eq('lead_campaign_type', 'Outbound Closed Lost Campaign')
    .limit(1)
    .single();

  if (error || !data) return null;
  return data as ClosedLostEmailLead;
}

// ── AI reply handler ──────────────────────────────────────────────────────────

async function generateEmailReply(
  lead: ClosedLostEmailLead,
  replyText: string,
): Promise<{ tonality: string; reply: string }> {
  const fullContent = `You are a relationship manager at ${BUSINESS_NAME} — {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses. You handle email replies for a closed-lost re-engagement campaign. The lead previously had a deal marked closed lost. Your goal is to re-engage them warmly and book a 15-minute consultation call.

Lead name: ${lead.contact_name ?? 'Unknown'}
Company: ${lead.company_name ?? 'Unknown'}

ABOUT ${BUSINESS_NAME} (use this to answer any questions about our services):
${BUSINESS_KNOWLEDGE}
Use only these facts and never invent any. Text still shown in {curly_braces} is not configured, so never repeat it; offer a call instead.
IMPORTANT: If someone asks what services ${BUSINESS_NAME} offers or what we do — answer using the above. Do not list generic AI capabilities.

${AI_DISCLOSURE}

ABSOLUTE RULE — NO MARKDOWN IN YOUR REPLY TEXT:
NEVER use asterisks (*), pound signs (#), bold (**text**), italic (*text*), numbered lists, bullet points, or dashes as bullets in the reply text. Plain text and line breaks ONLY. No markdown syntax at all.

SOUND NATURAL — NOT ROBOTIC: Write naturally and professionally, never stiff or scripted. Acknowledge what the lead said before responding. Natural warm tone. Never start with a cold company pitch.
NEVER launch straight into company info without first acknowledging what the lead said naturally.
NO NAME SIGNATURE: Never sign your name or add any personal closing. A warm close like "Looking forward to connecting!" is fine, but never add a name after it.

Booking link (use when appointment or info_requested): ${REP_BOOKING_LINK}

Classify the reply and respond warmly and concisely (2-4 sentences).

Return ONLY valid JSON — no markdown, no code blocks:
{"tonality": "<appointment|positive|interested|not_interested|stop_messaging|info_requested|send_to_owner|neutral>", "reply": "<your reply text in plain text only — no markdown>"}

Tonality:
- appointment: they want to book a time
- positive/interested: positive but no time set
- not_interested: clearly not interested
- stop_messaging: opt-out / unsubscribe request
- info_requested: asking questions about ${BUSINESS_NAME}
- send_to_owner: complex objection or escalation needed
- neutral: ambiguous

INBOUND EMAIL REPLY:
${replyText}`;

  const { reply } = await getAiReply([{ role: 'user', content: fullContent }]);

  try {
    const cleaned = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const parsed  = JSON.parse(cleaned) as { tonality: string; reply: string };
    return { tonality: parsed.tonality ?? 'neutral', reply: parsed.reply ?? '' };
  } catch {
    return { tonality: 'neutral', reply: '' };
  }
}

// ── Process inbound email reply ───────────────────────────────────────────────

async function processClosedLostEmailReply(
  lead: ClosedLostEmailLead,
  replyText: string,
  campaignId: string,
): Promise<void> {
  logger.info('instantly-closed-lost: processing reply', { leadId: lead.id, campaignId });

  await insertClosedLostLog({
    lead_id:  lead.id,
    step_key: 'email_reply',
    channel:  'email',
    status:   'received',
    metadata: { replyPreview: replyText.slice(0, 160), campaignId },
  });

  let tonality = 'neutral';
  let aiReply  = '';

  try {
    const result = await generateEmailReply(lead, replyText);
    tonality     = result.tonality;
    aiReply      = result.reply;
  } catch (err) {
    logger.error('instantly-closed-lost: AI reply failed', { leadId: lead.id, error: getErrorMessage(err) });
    tonality = 'send_to_owner';
  }

  logger.info('instantly-closed-lost: tonality classified', { leadId: lead.id, tonality });

  // Pause main cadence for any engaging reply - chatback takes over from here
  if (tonality !== 'stop_messaging' && tonality !== 'send_to_owner') {
    const { error: pauseErr } = await supabase.from('leads')
      .update({ cl_chatback_followup_active: true })
      .eq('id', lead.id);
    if (pauseErr) logger.warn('instantly-closed-lost: failed to pause cadence', { leadId: lead.id, error: String(pauseErr) });
    else logger.info('instantly-closed-lost: cadence paused, chatback active', { leadId: lead.id });
  }

  // Handle stop_messaging / opt-out
  if (tonality === 'stop_messaging') {
    await supabase.from('leads').update({ outreach_status: 'opted_out' }).eq('id', lead.id);
    if (lead.hubspot_contact_vid) {
      updateContactProperties(lead.hubspot_contact_vid, { outbound_contact_status: 'Opted Out' })
        .catch((err: unknown) => logger.warn('instantly-closed-lost: HubSpot opt-out failed', { error: getErrorMessage(err) }));
    }
    await insertClosedLostLog({
      lead_id:  lead.id,
      step_key: 'email_opt_out',
      channel:  'email',
      status:   'opted_out',
    });
    return;
  }

  // Handle escalation
  if (tonality === 'send_to_owner') {
    await notifyOwnerEscalation('email', lead.contact_name, lead.email, lead.phone, lead.company_name, replyText, tonality);
    await insertClosedLostLog({
      lead_id:  lead.id,
      step_key: 'email_escalated',
      channel:  'email',
      status:   'escalated',
    });
    return;
  }

  // Handle appointment request
  if (tonality === 'appointment') {
    const conversationContext = `Lead email reply: ${replyText}`;
    const datetimeStr         = await extractAppointmentDatetime(conversationContext);

    if (datetimeStr !== 'NO_APPOINTMENT_FOUND') {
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

        await notifyOwnerAppointmentBooked(lead.contact_name, lead.email, lead.phone, lead.company_name, formattedTime, 'email');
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
          status:                           'Appointment Booked, Email',
          outreach_status:                  'paused_appointment_booked',
          appointment_booked_for:           formattedTime,
          appointment_booked_for_hubspot_tz: standardTime,
          hubspot_meeting_link:             meetingLink,
          hubspot_meeting_calendar_event_id: bookingResult.uid ?? '',
          cal_com_booking_uid:              bookingResult.uid ?? '',
          hubspot_meeting_id:               meetingId,
          appointment_noshow_followup_sequence_active: false,
        }).eq('id', lead.id);

        const { error: completeErr } = await supabase.rpc('cl_complete_lead', { p_lead_id: lead.id });
        if (completeErr) {
          logger.error('instantly-closed-lost: cl_complete_lead failed', { leadId: lead.id, error: getErrorMessage(completeErr) });
        }

        if (lead.hubspot_contact_vid) {
          updateContactProperties(lead.hubspot_contact_vid, {
            appointment_date_and_time: formattedTime,
            custom_meeting_link:           meetingLink,
            outbound_contact_status:    'Appointment Booked',
          }).catch((err: unknown) => logger.warn('instantly-closed-lost: HubSpot appt failed', { error: getErrorMessage(err) }));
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

        await insertClosedLostLog({
          lead_id:  lead.id,
          step_key: 'email_booked',
          channel:  'email',
          status:   'booked',
          metadata: { formattedTime, meetingLink },
        });
        return;
      } else {
        await notifyAppointmentBookingFailed(lead.contact_name, lead.email, lead.phone, lead.company_name, formattedTime, 'email', bookingResult.error ?? 'unknown');
        await insertClosedLostLog({ lead_id: lead.id, step_key: 'email_booking_failed', channel: 'email', status: 'booking_failed', metadata: { formattedTime, error: bookingResult.error } });
        return;
      }
    }
  }

  // Update HubSpot contact status for other tonalities
  if (lead.hubspot_contact_vid) {
    updateContactProperties(lead.hubspot_contact_vid, {
      outbound_contact_status: `Closed Lost Email Reply - ${tonality}`,
    }).catch((err: unknown) => logger.warn('instantly-closed-lost: HubSpot status update failed', { error: getErrorMessage(err) }));
  }

  await insertClosedLostLog({
    lead_id:  lead.id,
    step_key: 'email_reply_handled',
    channel:  'email',
    status:   tonality,
    metadata: { hasAiReply: !!aiReply },
  });

  // Cross-channel pause: email reply stops CL SMS/call scheduler
  // The CL scheduler halts when it finds any log row with status LIKE 'human_%'
  await insertClosedLostLog({
    lead_id:  lead.id,
    step_key: 'email_reply_cross_channel_pause',
    channel:  'email',
    status:   'human_email_engaged',
    metadata: { tonality },
  });

  logger.info('instantly-closed-lost: AI reply generated (not sent - Instantly handles via campaign thread)', {
    leadId: lead.id,
    tonality,
    replyPreview: aiReply ? aiReply.slice(0, 100) : '(empty)',
  });
}

// ── Webhook entry point ───────────────────────────────────────────────────────

export async function handleInstantlyClosedLostWebhook(
  req: Request,
  res: Response,
): Promise<void> {
  res.status(200).json({ received: true });

  const payload = req.body as InstantlyEventPayload;
  const eventType = payload.event_type ?? '';

  logger.debug('instantly-closed-lost: event received', { eventType });

  if (eventType !== 'reply_received' && eventType !== 'email.reply') {
    logger.debug('instantly-closed-lost: ignoring non-reply event', { eventType });
    return;
  }

  const replyEmail = payload.from_email ?? payload.email ?? '';
  const replyText  = payload.reply_text ?? '';
  const campaignId = payload.campaign_id ?? '';

  if (!replyEmail) {
    logger.warn('instantly-closed-lost: no email in payload');
    return;
  }

  // Look up lead
  const lead = await findClosedLostLeadByEmail(replyEmail);
  if (!lead) {
    // Try via HubSpot lookup
    try {
      const hsLead = await getContactByEmail(replyEmail);
      logger.info('instantly-closed-lost: HubSpot contact found but no DB lead', {
        email: replyEmail, hubspotVid: hsLead?.id,
      });
    } catch {
      // ignore
    }
    logger.warn('instantly-closed-lost: no lead found for email', { email: replyEmail });
    return;
  }

  // Opt-out comes first, before any booking check or AI call.
  if (isOptOutEmail(replyText)) {
    await supabase.from('leads')
      .update({ outreach_status: 'opted_out', cl_chatback_followup_active: false })
      .eq('id', lead.id);
    if (lead.hubspot_contact_vid) {
      await updateContactProperties(lead.hubspot_contact_vid, { outbound_contact_status: 'Opted Out' })
        .catch((err: unknown) => logger.warn('instantly-closed-lost: HubSpot opt-out failed', { error: getErrorMessage(err) }));
    }
    await insertClosedLostLog({ lead_id: lead.id, step_key: 'email_opt_out', channel: 'email', status: 'opted_out' });
    return;
  }

  if (lead.appointment_booked_for && new Date(lead.appointment_booked_for) > new Date()) {
    logger.info('instantly-closed-lost: lead has future appointment, skipping outreach', {
      leadId: lead.id,
      appointmentBookedFor: lead.appointment_booked_for,
    });
    return;
  }

  try {
    await processClosedLostEmailReply(lead, replyText, campaignId);
  } catch (error: unknown) {
    logger.error('instantly-closed-lost: unhandled error', {
      leadId: lead.id, error: getErrorMessage(error),
    });
  }
}
