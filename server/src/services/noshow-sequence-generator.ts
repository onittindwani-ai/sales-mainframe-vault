import { supabase } from '../db/client';
import { getNoshowAiPrompt, updateNoshowFollowupSequences } from '../db/noshow-sequences';
import { getAiReply } from './ai';
import { getContactCompanyAndWebsite, getContactById } from './hubspot';
import { fetchNoshowMeetingContext } from './hubspot-context';
import { logger } from '../utils/logger';
import { AI_DISCLOSURE } from '../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

interface NoshowLeadRow {
  id: string;
  contact_name: string | null;
  email: string | null;
  company_name: string | null;
  website: string | null;
  location: string | null;
  hubspot_contact_vid: string | null;
  hubspotContactSummary: string | null;
  appointment_booked_for: string | null;
  hubspot_meeting_id: string | null;
}

export interface GeneratedNoshowSequences {
  sms_1: string;
  sms_2: string;
  sms_3: string;
  email1_subject: string;
  email1_body: string;
  email2_subject: string;
  email2_body: string;
  email3_subject: string;
  email3_body: string;
  voicemail_1_text: string;
  voicemail_2_text: string;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Template fill ─────────────────────────────────────────────────────────────

function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    return vars[key] !== undefined ? vars[key] : '';
  });
}

// ── JSON parse helper ─────────────────────────────────────────────────────────

function parseAiJson(raw: string): Record<string, unknown> {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(cleaned) as Record<string, unknown>;
}

// ── Lead fetch ────────────────────────────────────────────────────────────────

async function fetchLeadForNoshow(leadId: string): Promise<NoshowLeadRow | null> {
  const { data, error } = await supabase
    .from('leads')
    .select('id, contact_name, email, company_name, website, location, hubspot_contact_vid, hubspotContactSummary, appointment_booked_for, hubspot_meeting_id')
    .eq('id', leadId)
    .single();
  if (error || !data) {
    logger.error('fetchLeadForNoshow: not found', { leadId, error });
    return null;
  }

  const lead = data as NoshowLeadRow;
  const vid = lead.hubspot_contact_vid;

  // If any key fields are empty, fall back to HubSpot to fill them in
  const needsCompanyOrWebsite = (!lead.company_name || !lead.website) && vid;
  const needsLocationOrSummary = (!lead.location || !lead.hubspotContactSummary) && vid;
  const needsContactName = !lead.contact_name && vid;

  if (needsCompanyOrWebsite || needsLocationOrSummary || needsContactName) {
    try {
      // Fetch company + website from HubSpot
      if (needsCompanyOrWebsite) {
        const hs = await getContactCompanyAndWebsite(vid!);
        if (!lead.company_name && hs.companyName !== 'Not Provided') {
          lead.company_name = hs.companyName;
        }
        if (!lead.website && hs.website !== 'Not Provided') {
          lead.website = hs.website;
        }
      }

      // Fetch contact name, location + HubSpot summary from full contact properties
      if (needsLocationOrSummary || needsContactName) {
        const contact = await getContactById(vid!);
        const props = (contact as { properties?: Record<string, string> })?.properties ?? {};

        if (!lead.contact_name) {
          const first = props['firstname'] ?? '';
          const last  = props['lastname']  ?? '';
          const full  = [first, last].filter(Boolean).join(' ');
          if (full) lead.contact_name = full;
        }
        if (!lead.location) {
          const city  = props['city']  ?? '';
          const state = props['state'] ?? '';
          lead.location = [city, state].filter(Boolean).join(', ') || null;
        }
        if (!lead.hubspotContactSummary) {
          const parts: string[] = [];
          if (props['company'])    parts.push(`Company: ${props['company']}`);
          if (props['jobtitle'])   parts.push(`Title: ${props['jobtitle']}`);
          if (props['city'] || props['state']) parts.push(`Location: ${[props['city'], props['state']].filter(Boolean).join(', ')}`);
          if (props['hs_lead_status']) parts.push(`Lead Status: ${props['hs_lead_status']}`);
          if (props['notes_last_contacted']) parts.push(`Last Note: ${props['notes_last_contacted']}`);
          if (parts.length > 0) lead.hubspotContactSummary = parts.join(' | ');
        }
      }

      logger.info('fetchLeadForNoshow: HubSpot fallback applied', { leadId, vid });
    } catch (hsErr) {
      logger.warn('fetchLeadForNoshow: HubSpot fallback failed (non-fatal)', {
        leadId, error: getErrorMessage(hsErr),
      });
    }
  }

  return lead;
}

// ── Main generator ────────────────────────────────────────────────────────────

/**
 * Generates personalized SMS (3) and email (3) sequences for a no-show lead,
 * saves them to the no_show_followups row, and auto-enrolls in Instantly.
 * Idempotent: returns early if already completed.
 */
export async function generateNoshowSequences(
  noShowRowId: string,
  leadId: string,
): Promise<GeneratedNoshowSequences | null> {
  // Check current status
  const { data: existingRow, error: rowErr } = await supabase
    .from('no_show_followups')
    .select('sms_generation_status, email_generation_status, sms_1, sms_2, sms_3, email1_subject, email1_body, email2_subject, email2_body, email3_subject, email3_body, voicemail_1_text, voicemail_2_text')
    .eq('id', noShowRowId)
    .single();

  if (rowErr || !existingRow) {
    logger.error('generateNoshowSequences: no_show_followups row not found', { noShowRowId });
    return null;
  }

  const row = existingRow as Record<string, unknown>;

  // Return cached if already completed
  if (
    row['sms_generation_status'] === 'completed' &&
    row['email_generation_status'] === 'completed' &&
    row['voicemail_1_text']
  ) {
    logger.info('generateNoshowSequences: using cached sequences', { noShowRowId, leadId });
    return {
      sms_1:            String(row['sms_1'] ?? ''),
      sms_2:            String(row['sms_2'] ?? ''),
      sms_3:            String(row['sms_3'] ?? ''),
      email1_subject:   String(row['email1_subject'] ?? ''),
      email1_body:      String(row['email1_body'] ?? ''),
      email2_subject:   String(row['email2_subject'] ?? ''),
      email2_body:      String(row['email2_body'] ?? ''),
      email3_subject:   String(row['email3_subject'] ?? ''),
      email3_body:      String(row['email3_body'] ?? ''),
      voicemail_1_text: String(row['voicemail_1_text'] ?? ''),
      voicemail_2_text: String(row['voicemail_2_text'] ?? ''),
    };
  }

  logger.info('generateNoshowSequences: generating', { noShowRowId, leadId });

  const lead = await fetchLeadForNoshow(leadId);
  if (!lead) {
    logger.error('generateNoshowSequences: lead not found', { leadId });
    await updateNoshowFollowupSequences(noShowRowId, {
      sms_generation_status:   'failed',
      email_generation_status: 'failed',
    });
    return null;
  }

  const fullName  = lead.contact_name ?? '';
  const firstName = fullName.trim().split(/\s+/)[0] ?? '';
  const lastName  = fullName.trim().split(/\s+/).slice(1).join(' ');

  // Fetch HubSpot meeting context and both AI prompts in parallel
  const token = process.env.HUBSPOT_ACCESS_TOKEN ?? '';
  const [meetingCtx, smsPromptTemplate, emailPromptTemplate, voicemailPromptTemplate] = await Promise.all([
    (lead.hubspot_contact_vid && token)
      ? fetchNoshowMeetingContext(lead.hubspot_contact_vid, lead.hubspot_meeting_id ?? null, token)
      : Promise.resolve({ rep_name: '', meeting_host_name: '', appointment_date: '', meeting_location: '' }),
    getNoshowAiPrompt('noshow_sms_sequence'),
    getNoshowAiPrompt('noshow_email_sequence'),
    getNoshowAiPrompt('noshow_voicemail_sequence'),
  ]);

  const appointmentDate = meetingCtx.appointment_date || (lead.appointment_booked_for ?? '');

  const baseTemplateVars: Record<string, string> = {
    first_name:              firstName,
    last_name:               lastName,
    company_name:            lead.company_name ?? '',
    email:                   lead.email ?? '',
    website:                 lead.website ?? '',
    location:                lead.location ?? '',
    appointment_booked_for:  appointmentDate,
    appointment_date:        appointmentDate,
    meeting_host_name:       meetingCtx.meeting_host_name,
    meeting_location:        meetingCtx.meeting_location,
    hubspot_contact_summary: lead.hubspotContactSummary ?? '',
  };

  // SMS includes rep_name (sender persona); email does not
  const smsTemplateVars:   Record<string, string> = { ...baseTemplateVars, rep_name: meetingCtx.rep_name };
  const emailTemplateVars: Record<string, string> = { ...baseTemplateVars };

  const filledSmsPrompt      = fillTemplate(smsPromptTemplate, smsTemplateVars);
  const filledEmailPrompt    = fillTemplate(emailPromptTemplate, emailTemplateVars);
  const filledVoicemailPrompt = fillTemplate(voicemailPromptTemplate, smsTemplateVars);

  // Call AI in parallel
  const [smsAiResult, emailAiResult, voicemailAiResult] = await Promise.all([
    getAiReply([{ role: 'user', content: `${filledSmsPrompt}\n\n${AI_DISCLOSURE}` }]),
    getAiReply([{ role: 'user', content: `${filledEmailPrompt}\n\n${AI_DISCLOSURE}` }]),
    getAiReply([{ role: 'user', content: `${filledVoicemailPrompt}\n\n${AI_DISCLOSURE}` }]),
  ]);

  // Parse SMS response
  let smsParsed: Record<string, unknown>;
  try {
    smsParsed = parseAiJson(smsAiResult.reply);
  } catch (err) {
    logger.error('generateNoshowSequences: SMS JSON parse failed', {
      noShowRowId, error: getErrorMessage(err), raw: smsAiResult.reply.slice(0, 200),
    });
    await updateNoshowFollowupSequences(noShowRowId, { sms_generation_status: 'failed' });
    throw new Error(`Noshow SMS JSON parse failed: ${getErrorMessage(err)}`);
  }

  // Parse email response
  let emailParsed: Record<string, unknown>;
  try {
    emailParsed = parseAiJson(emailAiResult.reply);
  } catch (err) {
    logger.error('generateNoshowSequences: email JSON parse failed', {
      noShowRowId, error: getErrorMessage(err), raw: emailAiResult.reply.slice(0, 200),
    });
    await updateNoshowFollowupSequences(noShowRowId, { email_generation_status: 'failed' });
    throw new Error(`Noshow email JSON parse failed: ${getErrorMessage(err)}`);
  }

  // Parse voicemail response
  let voicemailParsed: Record<string, unknown>;
  try {
    voicemailParsed = parseAiJson(voicemailAiResult.reply);
  } catch (err) {
    logger.error('generateNoshowSequences: voicemail JSON parse failed', {
      noShowRowId, error: getErrorMessage(err), raw: voicemailAiResult.reply.slice(0, 200),
    });
    voicemailParsed = {};
  }

  const smsSeq      = (smsParsed['sequence']      as Record<string, Record<string, string>>) ?? {};
  const emailSeq    = (emailParsed['sequence']    as Record<string, Record<string, string>>) ?? {};
  const vmSeq       = (voicemailParsed['sequence'] as Record<string, Record<string, string>>) ?? {};

  const sequences: GeneratedNoshowSequences = {
    sms_1:            smsSeq['sms_1']?.['body'] ?? '',
    sms_2:            smsSeq['sms_2']?.['body'] ?? '',
    sms_3:            smsSeq['sms_3']?.['body'] ?? '',
    email1_subject:   emailSeq['email_1']?.['subject'] ?? '',
    email1_body:      emailSeq['email_1']?.['body'] ?? '',
    email2_subject:   emailSeq['email_2']?.['subject'] ?? '',
    email2_body:      emailSeq['email_2']?.['body'] ?? '',
    email3_subject:   emailSeq['email_3']?.['subject'] ?? '',
    email3_body:      emailSeq['email_3']?.['body'] ?? '',
    voicemail_1_text: vmSeq['vm_1']?.['script'] ?? '',
    voicemail_2_text: vmSeq['vm_2']?.['script'] ?? '',
  };

  // Persist sequences + mark generated
  await updateNoshowFollowupSequences(noShowRowId, {
    ...sequences,
    sms_generation_status:   'completed',
    email_generation_status: 'completed',
    sequences_generated_at:  new Date().toISOString(),
  });

  logger.info('generateNoshowSequences: sequences saved', { noShowRowId, leadId });

  return sequences;
}
