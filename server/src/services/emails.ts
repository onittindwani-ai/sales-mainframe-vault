import axios from 'axios';
import type { Lead } from '../db/leads';
import { supabase } from '../db/client';
import { getGeneratedSequence } from '../db/generated-sequences';
import { generateEmailSequence } from './sequence-generator';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';

export interface EmailResult {
  leadId: string;
  /** @alias leadId - kept for scheduler compatibility */
  instantlyLeadId: string;
}

function getFirstName(contactName: string | null): string {
  if (!contactName) return '';
  return contactName.trim().split(/\s+/)[0] ?? '';
}

function getLastName(contactName: string | null): string {
  if (!contactName) return '';
  const parts = contactName.trim().split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(' ') : '';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function verifyEmail(email: string): Promise<boolean> {
  try {
    const response = await axios.get<{ email: string; deliverable: boolean; reason?: string }>(
      `${process.env.EMAIL_VERIFY_URL || 'https://verify.example.com/api/validate'}?email=${encodeURIComponent(email)}`,
      { timeout: 8000 },
    );
    const deliverable = response.data?.deliverable !== false;
    logger.info('verifyEmail: result', { email, deliverable, reason: response.data?.reason });
    return deliverable;
  } catch (err: unknown) {
    // Verifier unavailable - allow enrollment
    logger.warn('verifyEmail: verifier request failed, allowing enrollment', {
      email,
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

export async function addLeadToCampaign(
  lead: Lead,
  campaignId: string,
): Promise<EmailResult> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) {
    throw new Error('Missing env var: INSTANTLY_API_KEY');
  }

  if (!lead.email) {
    throw new Error('addLeadToCampaign: lead has no email');
  }

  const emailDeliverable = await verifyEmail(lead.email);
  if (!emailDeliverable) {
    logger.warn('addLeadToCampaign: email not deliverable, skipping enrollment', {
      leadId: lead.id,
      email: lead.email,
    });

    // Update leads table
    void Promise.resolve(
      supabase.from('leads').update({
        status: 'Email Invalid - Sequence Not Started',
      }).eq('id', lead.id),
    ).catch(() => {});

    // Update HubSpot if VID available
    if (lead.hubspot_contact_vid) {
      try {
        const { updateContactProperties } = await import('./hubspot');
        await updateContactProperties(lead.hubspot_contact_vid, {
          outbound_contact_status: 'Email Invalid - Sequence Not Started',
        });
      } catch { /* non-fatal */ }
    }

    throw new Error(`addLeadToCampaign: email not deliverable for lead ${lead.id}`);
  }

  logger.info('addLeadToCampaign: starting enrollment', { leadId: lead.id, email: lead.email, campaignId });

  // Ensure sequences are generated
  let seq = await getGeneratedSequence(lead.id);
  if (!seq || seq.email_generation_status !== 'generated') {
    logger.info('addLeadToCampaign: generating email sequences', { leadId: lead.id });
    await generateEmailSequence(lead);
    seq = await getGeneratedSequence(lead.id);
  }

  if (!seq) {
    throw new Error(`addLeadToCampaign: no sequence available after generation for lead ${lead.id}`);
  }

  try {
    const variables: Record<string, string> = {
      email1subject: seq.email1_subject ?? '',
      email1body: seq.email1_body ?? '',
      email2subject: seq.email2_subject ?? '',
      email2body: seq.email2_body ?? '',
      email3subject: seq.email3_subject ?? '',
      email3body: seq.email3_body ?? '',
    };
    if (seq.email4_subject || seq.email4_body) {
      variables['email4subject'] = seq.email4_subject ?? '';
      variables['email4body'] = seq.email4_body ?? '';
    }

    const payload = {
      email: lead.email,
      first_name: getFirstName(lead.contact_name),
      last_name: getLastName(lead.contact_name),
      company_name: lead.company_name,
      campaign: campaignId,
      skip_if_in_workspace: false,
      skip_if_in_campaign: true,
      skip_if_in_list: true,
      custom_variables: variables,
    };
    logger.info('addLeadToCampaign: sending to Instantly API', { leadId: lead.id, payload });
    assertSystemActive('emails:addLeadToCampaign');

    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    logger.info('addLeadToCampaign: Instantly API response', {
      leadId: lead.id,
      status: response.status,
      data: response.data,
    });

    const data = response.data as Record<string, unknown>;
    const leadId = ((data['id'] ?? data['lead_id']) as string) ?? '';
    return { leadId, instantlyLeadId: leadId };
  } catch (error: unknown) {
    const axiosError = error as { response?: { status?: number; data?: unknown } };
    logger.error('addLeadToCampaign failed', {
      leadId: lead.id,
      campaignId,
      status: axiosError?.response?.status,
      responseData: axiosError?.response?.data,
      error,
    });
    throw new Error(`addLeadToCampaign failed: ${getErrorMessage(error)}`);
  }
}

/**
 * Enroll a lead in the "more info via email" Instantly campaign.
 * Matches the n8n node exactly - only company_name in custom_variables,
 * plus the required flags (lt_interest_status, pl_value_lead, etc.).
 * Does NOT generate or attach email sequence variables.
 */
export async function enrollLeadInInfoRequestCampaign(params: {
  campaignId: string;
  email: string;
  phone: string;
  website: string;
  companyName: string;
  leadId: string;
}): Promise<string> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error('Missing env var: INSTANTLY_API_KEY');

  const payload = {
    campaign: params.campaignId,
    email: params.email,
    website: params.website,
    phone: params.phone,
    lt_interest_status: 1,
    pl_value_lead: 'High',
    skip_if_in_workspace: false,
    skip_if_in_campaign: true,
    skip_if_in_list: true,
    verify_leads_for_lead_finder: false,
    verify_leads_on_import: false,
    custom_variables: {
      company_name: params.companyName,
    },
  };

  logger.info('enrollLeadInInfoRequestCampaign: sending to Instantly API', {
    leadId: params.leadId,
    payload,
  });

  try {
    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    logger.info('enrollLeadInInfoRequestCampaign: Instantly API response', {
      leadId: params.leadId,
      status: response.status,
      data: response.data,
    });

    const data = response.data as Record<string, unknown>;
    return ((data['id'] ?? data['lead_id']) as string) ?? '';
  } catch (error: unknown) {
    const axiosError = error as { response?: { status?: number; data?: unknown } };
    logger.error('enrollLeadInInfoRequestCampaign failed', {
      leadId: params.leadId,
      status: axiosError?.response?.status,
      responseData: axiosError?.response?.data,
      error: getErrorMessage(error),
    });
    throw new Error(`enrollLeadInInfoRequestCampaign failed: ${getErrorMessage(error)}`);
  }
}
