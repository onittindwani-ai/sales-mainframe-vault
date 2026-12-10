import axios from 'axios';
import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { updateContactProperties } from '../../services/hubspot';
import { logger } from '../../utils/logger';

const HUBSPOT_BASE_URL = 'https://api.hubapi.com';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── Phone normalization ──────────────────────────────────────────────────────

function normalizePhoneVariants(raw: string): string[] {
  const digits = raw.replace(/\D/g, '');
  const variants = new Set<string>([raw.trim()]);

  if (digits.length === 11 && digits.startsWith('1')) {
    const ten = digits.slice(1);
    variants.add(`+1${ten}`);
    variants.add(`1${ten}`);
    variants.add(ten);
    variants.add(`+${digits}`);
  } else if (digits.length === 10) {
    variants.add(digits);
    variants.add(`1${digits}`);
    variants.add(`+1${digits}`);
    variants.add(`+${digits}`);
  } else {
    variants.add(digits);
    variants.add(`+${digits}`);
  }

  return [...variants];
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

function validateApiKey(req: Request, res: Response): boolean {
  const key = req.headers['x-api-key'];
  const expected = process.env.PAUSE_LEAD_API_KEY;
  if (!expected) {
    logger.error('PAUSE_LEAD_API_KEY env var not set');
    res.status(500).json({ success: false, error: 'Server misconfiguration' });
    return false;
  }
  if (key !== expected) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

// ─── Supabase lookup ─────────────────────────────────────────────────────────

interface LeadRow {
  id: string;
  phone: string | null;
  instantly_lead_id: string | null;
  hubspot_contact_vid: string | null;
  outreach_status: string | null;
}

async function findLeadByPhoneVariants(variants: string[]): Promise<LeadRow | null> {
  // Values go through .in(), which escapes them. Never build a filter string from request input.
  for (const column of ['phone', 'personal_phone_number']) {
    const { data, error } = await supabase
      .from('leads')
      .select('id, phone, instantly_lead_id, hubspot_contact_vid, outreach_status')
      .in(column, variants)
      .limit(1)
      .maybeSingle();

    if (error) {
      logger.warn('findLeadByPhoneVariants: query error', { error: error.message });
      return null;
    }
    if (data) return data as LeadRow;
  }
  return null;
}

// ─── HubSpot multi-variant lookup ────────────────────────────────────────────

async function findHubSpotVidByPhoneVariants(variants: string[]): Promise<string | null> {
  const token = process.env.HUBSPOT_ACCESS_TOKEN;
  if (!token) return null;

  const filterGroups = variants.flatMap((v) => [
    { filters: [{ propertyName: 'phone', operator: 'EQ', value: v }] },
    { filters: [{ propertyName: 'mobilephone', operator: 'EQ', value: v }] },
  ]);

  try {
    const response = await axios.post(
      `${HUBSPOT_BASE_URL}/crm/v3/objects/contacts/search`,
      { filterGroups, limit: 1, properties: ['hs_object_id'] },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
    );
    const results = (response.data as { results: Array<{ id: string }> }).results;
    return results.length > 0 ? (results[0]?.id ?? null) : null;
  } catch (err) {
    logger.warn('findHubSpotVidByPhoneVariants: failed (non-fatal)', { error: getErrorMessage(err) });
    return null;
  }
}

// ─── Instantly pause / resume ─────────────────────────────────────────────────

async function setInstantlyLeadStatus(instantlyLeadId: string, status: number): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) return;

  try {
    await axios.patch(
      `https://api.instantly.ai/api/v2/leads/${instantlyLeadId}`,
      { pl_status: status },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      },
    );
    logger.info('setInstantlyLeadStatus: success', { instantlyLeadId, status });
  } catch (err) {
    logger.warn('setInstantlyLeadStatus: failed (non-fatal)', {
      instantlyLeadId,
      status,
      error: getErrorMessage(err),
    });
  }
}

const INSTANTLY_STATUS_PAUSED = 2;
const INSTANTLY_STATUS_ACTIVE = 1;

// ─── POST /webhooks/pause-lead ────────────────────────────────────────────────

export async function handlePauseLead(req: Request, res: Response): Promise<void> {
  if (!validateApiKey(req, res)) return;

  const { phone } = req.body as { phone?: string };
  if (!phone || typeof phone !== 'string' || !/^\+?[0-9\s().-]{5,32}$/.test(phone.trim())) {
    res.status(400).json({ success: false, error: 'Missing or invalid field: phone' });
    return;
  }

  const variants = normalizePhoneVariants(phone.trim());
  logger.info('pause-lead: request received', { phone, variantCount: variants.length });

  const lead = await findLeadByPhoneVariants(variants);
  if (!lead) {
    logger.warn('pause-lead: lead not found', { phone, variants });
    res.status(404).json({ success: false, error: 'Lead not found for the given phone number' });
    return;
  }

  logger.info('pause-lead: pausing lead across all channels', { leadId: lead.id });

  // 1. Supabase - stop all schedulers for this lead
  const { error: dbErr } = await supabase
    .from('leads')
    .update({ outreach_status: 'paused' })
    .eq('id', lead.id);
  if (dbErr) {
    logger.error('pause-lead: Supabase update failed', { leadId: lead.id, error: dbErr.message });
  } else {
    logger.info('pause-lead: outreach_status → paused', { leadId: lead.id });
  }

  // 2. Instantly - pause lead across all campaigns
  if (lead.instantly_lead_id) {
    await setInstantlyLeadStatus(lead.instantly_lead_id, INSTANTLY_STATUS_PAUSED);
  } else {
    logger.info('pause-lead: no instantly_lead_id on record, skipping Instantly pause', { leadId: lead.id });
  }

  // 3. HubSpot - find contact and mark as paused
  const hubspotVid = lead.hubspot_contact_vid ?? (await findHubSpotVidByPhoneVariants(variants));
  if (hubspotVid) {
    try {
      await updateContactProperties(hubspotVid, { outbound_contact_status: 'Paused - Called Back' });
      logger.info('pause-lead: HubSpot contact updated', { hubspotVid, leadId: lead.id });
    } catch (err) {
      logger.warn('pause-lead: HubSpot update failed (non-fatal)', {
        hubspotVid,
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  } else {
    logger.warn('pause-lead: HubSpot contact not found', { phone, leadId: lead.id });
  }

  res.json({ success: true, leadId: lead.id, message: 'Lead paused across all channels' });
}

// ─── POST /webhooks/resume-lead ───────────────────────────────────────────────

export async function handleResumeLead(req: Request, res: Response): Promise<void> {
  if (!validateApiKey(req, res)) return;

  const { phone } = req.body as { phone?: string };
  if (!phone || typeof phone !== 'string' || !/^\+?[0-9\s().-]{5,32}$/.test(phone.trim())) {
    res.status(400).json({ success: false, error: 'Missing or invalid field: phone' });
    return;
  }

  const variants = normalizePhoneVariants(phone.trim());
  logger.info('resume-lead: request received', { phone, variantCount: variants.length });

  const lead = await findLeadByPhoneVariants(variants);
  if (!lead) {
    logger.warn('resume-lead: lead not found', { phone, variants });
    res.status(404).json({ success: false, error: 'Lead not found for the given phone number' });
    return;
  }

  logger.info('resume-lead: resuming lead across all channels', { leadId: lead.id });

  // 1. Supabase - re-enable schedulers for this lead
  const { error: dbErr } = await supabase
    .from('leads')
    .update({ outreach_status: 'active' })
    .eq('id', lead.id);
  if (dbErr) {
    logger.error('resume-lead: Supabase update failed', { leadId: lead.id, error: dbErr.message });
  } else {
    logger.info('resume-lead: outreach_status → active', { leadId: lead.id });
  }

  // 2. Instantly - resume lead across all campaigns
  if (lead.instantly_lead_id) {
    await setInstantlyLeadStatus(lead.instantly_lead_id, INSTANTLY_STATUS_ACTIVE);
  } else {
    logger.info('resume-lead: no instantly_lead_id on record, skipping Instantly resume', { leadId: lead.id });
  }

  // 3. HubSpot - find contact and mark as active
  const hubspotVid = lead.hubspot_contact_vid ?? (await findHubSpotVidByPhoneVariants(variants));
  if (hubspotVid) {
    try {
      await updateContactProperties(hubspotVid, { outbound_contact_status: 'Active' });
      logger.info('resume-lead: HubSpot contact updated', { hubspotVid, leadId: lead.id });
    } catch (err) {
      logger.warn('resume-lead: HubSpot update failed (non-fatal)', {
        hubspotVid,
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  } else {
    logger.warn('resume-lead: HubSpot contact not found', { phone, leadId: lead.id });
  }

  res.json({ success: true, leadId: lead.id, message: 'Lead resumed across all channels' });
}
