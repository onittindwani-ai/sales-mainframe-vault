import axios from 'axios';
import { supabase } from '../db/client';
import {
  getClosedLostAiPrompt,
  getClosedLostGeneratedSequence,
  upsertClosedLostGeneratedSequence,
  markClosedLostSequenceSkipped,
  ClosedLostGeneratedSequence,
} from '../db/closed-lost-sequences';
import { getAiReply } from './ai';
import { logger } from '../utils/logger';
import { LEAD_SEGMENT } from './business-config';
import { AI_DISCLOSURE } from '../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClosedLostLeadRow {
  id: string;
  contact_name: string | null;
  email: string | null;
  company_name: string | null;
  hubspot_contact_vid: string | null;
  hubspotContactSummary?: string | null;
  cl_deal_lost_reason: string | null;
  cl_deal_name: string | null;
  cl_last_name: string | null;
  cl_close_date: string | null;
  cl_rep_name: string | null;
  cl_latest_traffic_source: string | null;
}

export interface GeneratedClosedLostSequences {
  sms_1: string;
  sms_2: string;
  sms_3: string;
  sms_4: string;
  email1_subject: string;
  email1_body: string;
  email2_subject: string;
  email2_body: string;
  email3_subject: string;
  email3_body: string;
  email4_subject: string;
  email4_body: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── HubSpot helpers ───────────────────────────────────────────────────────────

async function fetchHubSpotContactOwnerName(ownerId: string): Promise<string> {
  const apiKey = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!apiKey || !ownerId) return '';
  try {
    const resp = await axios.get(
      `https://api.hubapi.com/crm/v3/owners/${ownerId}`,
      { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 8000 },
    );
    const d = resp.data as Record<string, unknown>;
    return String(d['firstName'] ?? '');
  } catch (err) {
    logger.warn('fetchHubSpotContactOwnerName failed', { ownerId, error: getErrorMessage(err) });
    return '';
  }
}

async function fetchHubSpotContactDetails(contactVid: string): Promise<{
  ownerId: string;
  latestTrafficSource: string;
}> {
  const apiKey = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!apiKey || !contactVid) return { ownerId: '', latestTrafficSource: '' };
  try {
    const resp = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactVid}`,
      {
        params: {
          properties: 'hubspot_owner_id,latest_traffic_source_drill_down_2',
        },
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 8000,
      },
    );
    const props = (resp.data as Record<string, Record<string, unknown>>)['properties'] ?? {};
    return {
      ownerId:            String(props['hubspot_owner_id'] ?? ''),
      latestTrafficSource: String(props['latest_traffic_source_drill_down_2'] ?? ''),
    };
  } catch (err) {
    logger.warn('fetchHubSpotContactDetails failed', { contactVid, error: getErrorMessage(err) });
    return { ownerId: '', latestTrafficSource: '' };
  }
}

async function fetchHubSpotAssociatedDealCloseDate(contactVid: string): Promise<string> {
  const apiKey = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!apiKey || !contactVid) return '';
  try {
    const assocResp = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${contactVid}/associations/deals`,
      { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 8000 },
    );
    const results = (assocResp.data as Record<string, unknown[]>)['results'] ?? [];
    if (!results.length) return '';
    const dealId = String((results[0] as Record<string, unknown>)['id'] ?? '');
    if (!dealId) return '';
    const dealResp = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/deals/${dealId}`,
      {
        params: { properties: 'closedate' },
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 8000,
      },
    );
    const dealProps = (dealResp.data as Record<string, Record<string, unknown>>)['properties'] ?? {};
    const closeDateRaw = String(dealProps['closedate'] ?? '');
    if (!closeDateRaw) return '';
    const d = new Date(closeDateRaw);
    if (isNaN(d.getTime())) return closeDateRaw;
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch (err) {
    logger.warn('fetchHubSpotAssociatedDealCloseDate failed', { contactVid, error: getErrorMessage(err) });
    return '';
  }
}

// ── Prompt template fill ──────────────────────────────────────────────────────

function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    return vars[key] !== undefined ? vars[key] : '';
  });
}

// ── Deal age in days ──────────────────────────────────────────────────────────

function computeDealAgeDays(closeDateStr: string | null | undefined): number {
  if (!closeDateStr) return 0;
  try {
    const d = new Date(closeDateStr);
    if (isNaN(d.getTime())) return 0;
    return Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
  } catch {
    return 0;
  }
}

// ── JSON parse helper ─────────────────────────────────────────────────────────

function parseAiJson(raw: string): Record<string, unknown> {
  const cleaned = raw.trim().replace(/^```[a-zA-Z]*\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(cleaned) as Record<string, unknown>;
}

// ── Main generator ────────────────────────────────────────────────────────────

export async function generateClosedLostSequences(
  lead: ClosedLostLeadRow,
): Promise<GeneratedClosedLostSequences | null> {
  // 1. Return cached if exists and not skipped
  const existing = await getClosedLostGeneratedSequence(lead.id);
  if (existing && existing.email_generation_status === 'skipped') {
    logger.info('generateClosedLostSequences: lead was previously skipped', { leadId: lead.id });
    return null;
  }
  if (
    existing &&
    existing.email_generation_status === 'completed' &&
    existing.sms_generation_status === 'completed'
  ) {
    logger.info('generateClosedLostSequences: using cached sequences', { leadId: lead.id });
    return sequenceFromRow(existing);
  }

  logger.info('generateClosedLostSequences: generating', { leadId: lead.id });

  // 2. Fetch HubSpot enrichment
  let repName        = lead.cl_rep_name ?? '';
  let closeDate      = lead.cl_close_date ?? '';
  let trafficSource  = lead.cl_latest_traffic_source ?? '';

  if (lead.hubspot_contact_vid) {
    const [contactDetails, fetchedCloseDate] = await Promise.all([
      fetchHubSpotContactDetails(lead.hubspot_contact_vid),
      closeDate ? Promise.resolve(closeDate) : fetchHubSpotAssociatedDealCloseDate(lead.hubspot_contact_vid),
    ]);

    if (!trafficSource && contactDetails.latestTrafficSource) {
      trafficSource = contactDetails.latestTrafficSource;
    }
    if (!closeDate && fetchedCloseDate) {
      closeDate = fetchedCloseDate;
    }
    if (!repName && contactDetails.ownerId) {
      repName = await fetchHubSpotContactOwnerName(contactDetails.ownerId);
    }

    // 3. Persist fetched values back to leads table
    const updates: Record<string, string> = {};
    if (closeDate && !lead.cl_close_date)           updates['cl_close_date'] = closeDate;
    if (repName && !lead.cl_rep_name)               updates['cl_rep_name'] = repName;
    if (trafficSource && !lead.cl_latest_traffic_source) updates['cl_latest_traffic_source'] = trafficSource;
    if (Object.keys(updates).length > 0) {
      await supabase.from('leads').update(updates).eq('id', lead.id);
    }
  }

  const fullName   = lead.contact_name ?? '';
  const firstName  = fullName.trim().split(/\s+/)[0] ?? '';
  const lastName   = lead.cl_last_name ?? fullName.trim().split(/\s+/).slice(1).join(' ');
  const dealAgeDays = computeDealAgeDays(closeDate);

  const templateVars: Record<string, string> = {
    first_name:                              firstName,
    last_name:                               lastName,
    email:                                   lead.email ?? '',
    company_name:                            lead.company_name ?? '',
    lead_type:                               LEAD_SEGMENT,
    rep_name:                                repName,
    deal_lost_reason:                        lead.cl_deal_lost_reason ?? '',
    deal_age_days:                           String(dealAgeDays),
    deal_name:                               lead.cl_deal_name ?? '',
    close_date:                              closeDate,
    latest_traffic_source_drill_down_2:      trafficSource,
    hubspot_contact_summary:                 lead.hubspotContactSummary ?? '',
  };

  // 4. Fetch both prompts in parallel
  const [smsPromptTemplate, emailPromptTemplate] = await Promise.all([
    getClosedLostAiPrompt('closed_lost_sms_sequence'),
    getClosedLostAiPrompt('closed_lost_email_sequence'),
  ]);

  const filledSmsPrompt   = fillTemplate(smsPromptTemplate, templateVars);
  const filledEmailPrompt = fillTemplate(emailPromptTemplate, templateVars);

  // 5. Call AI in parallel
  const [smsAiResult, emailAiResult] = await Promise.all([
    getAiReply([{ role: 'user', content: `${filledSmsPrompt}\n\n${AI_DISCLOSURE}` }]),
    getAiReply([{ role: 'user', content: `${filledEmailPrompt}\n\n${AI_DISCLOSURE}` }]),
  ]);

  // 6. Parse SMS response
  let smsParsed: Record<string, unknown>;
  try {
    smsParsed = parseAiJson(smsAiResult.reply);
  } catch (err) {
    logger.error('generateClosedLostSequences: SMS JSON parse failed', { leadId: lead.id, error: getErrorMessage(err), raw: smsAiResult.reply.slice(0, 200) });
    throw new Error(`SMS JSON parse failed: ${getErrorMessage(err)}`);
  }

  // 7. Check skip from SMS response
  if (smsParsed['skip'] === true) {
    const skipReason = String(smsParsed['reason'] ?? 'Not a target business');
    logger.info('generateClosedLostSequences: AI returned skip=true', { leadId: lead.id, reason: skipReason });
    await markClosedLostSequenceSkipped(lead.id, skipReason);
    await supabase.rpc('cl_skip_lead', { p_lead_id: lead.id });
    return null;
  }

  // 8. Parse email response
  let emailParsed: Record<string, unknown>;
  try {
    emailParsed = parseAiJson(emailAiResult.reply);
  } catch (err) {
    logger.error('generateClosedLostSequences: email JSON parse failed', { leadId: lead.id, error: getErrorMessage(err), raw: emailAiResult.reply.slice(0, 200) });
    throw new Error(`Email JSON parse failed: ${getErrorMessage(err)}`);
  }

  if (emailParsed['skip'] === true) {
    const skipReason = String(emailParsed['reason'] ?? 'Not a target business');
    logger.info('generateClosedLostSequences: email AI returned skip=true', { leadId: lead.id, reason: skipReason });
    await markClosedLostSequenceSkipped(lead.id, skipReason);
    await supabase.rpc('cl_skip_lead', { p_lead_id: lead.id });
    return null;
  }

  const smsSeq   = (smsParsed['sequence'] as Record<string, Record<string, string>>) ?? {};
  const emailSeq = (emailParsed['sequence'] as Record<string, Record<string, string>>) ?? {};

  const sequences: GeneratedClosedLostSequences = {
    sms_1:          smsSeq['sms_1']?.['body'] ?? '',
    sms_2:          smsSeq['sms_2']?.['body'] ?? '',
    sms_3:          smsSeq['sms_3']?.['body'] ?? '',
    sms_4:          smsSeq['sms_4']?.['body'] ?? '',
    email1_subject: emailSeq['email_1']?.['subject'] ?? '',
    email1_body:    emailSeq['email_1']?.['body'] ?? '',
    email2_subject: emailSeq['email_2']?.['subject'] ?? '',
    email2_body:    emailSeq['email_2']?.['body'] ?? '',
    email3_subject: emailSeq['email_3']?.['subject'] ?? '',
    email3_body:    emailSeq['email_3']?.['body'] ?? '',
    email4_subject: emailSeq['email_4']?.['subject'] ?? '',
    email4_body:    emailSeq['email_4']?.['body'] ?? '',
  };

  // 9. Persist
  await upsertClosedLostGeneratedSequence(lead.id, {
    ...sequences,
    email_generation_status: 'completed',
    sms_generation_status:   'completed',
    generated_at:            new Date().toISOString(),
  });

  logger.info('generateClosedLostSequences: complete', { leadId: lead.id });
  return sequences;
}

// ── Helper to convert DB row to sequences object ──────────────────────────────

function sequenceFromRow(row: ClosedLostGeneratedSequence): GeneratedClosedLostSequences {
  return {
    sms_1:          row.sms_1 ?? '',
    sms_2:          row.sms_2 ?? '',
    sms_3:          row.sms_3 ?? '',
    sms_4:          row.sms_4 ?? '',
    email1_subject: row.email1_subject ?? '',
    email1_body:    row.email1_body ?? '',
    email2_subject: row.email2_subject ?? '',
    email2_body:    row.email2_body ?? '',
    email3_subject: row.email3_subject ?? '',
    email3_body:    row.email3_body ?? '',
    email4_subject: row.email4_subject ?? '',
    email4_body:    row.email4_body ?? '',
  };
}
