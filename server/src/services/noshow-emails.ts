import axios from 'axios';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface NoshowLeadForEmail {
  id: string;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
}

export interface NoshowEmailSequences {
  email1_subject: string;
  email1_body: string;
  email2_subject: string;
  email2_body: string;
}

export async function enrollNoshowInInstantly(
  lead: NoshowLeadForEmail,
  sequences: NoshowEmailSequences,
): Promise<boolean> {
  const apiKey     = process.env.INSTANTLY_API_KEY;
  const campaignId = process.env.NOSHOW_INSTANTLY_CAMPAIGN_ID;

  if (!campaignId) {
    logger.warn('enrollNoshowInInstantly: missing NOSHOW_INSTANTLY_CAMPAIGN_ID', { leadId: lead.id });
    return false;
  }

  if (!apiKey) {
    logger.warn('enrollNoshowInInstantly: missing INSTANTLY_API_KEY', { leadId: lead.id });
    return false;
  }
  if (!lead.email) {
    logger.warn('enrollNoshowInInstantly: lead has no email', { leadId: lead.id });
    return false;
  }

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName  = nameParts.slice(1).join(' ');

  const payload = {
    campaign:             campaignId,
    email:                lead.email,
    first_name:           firstName,
    last_name:            lastName,
    company_name:         lead.company_name ?? '',
    skip_if_in_workspace: false,
    skip_if_in_campaign:  true,
    skip_if_in_list:      true,
    custom_variables: {
      email1subject: sequences.email1_subject,
      email1body:    sequences.email1_body,
      email2subject: sequences.email2_subject,
      email2body:    sequences.email2_body,
    },
  };

  logger.info('enrollNoshowInInstantly: enrolling', {
    leadId: lead.id, email: lead.email, campaignId,
  });

  assertSystemActive('noshow-emails:enrollNoshowInInstantly');
  try {
    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 10000 },
    );
    logger.info('enrollNoshowInInstantly: success', {
      leadId: lead.id, status: response.status,
    });
    return true;
  } catch (error: unknown) {
    const axiosErr = error as { response?: { status?: number; data?: unknown } };
    logger.error('enrollNoshowInInstantly failed', {
      leadId:       lead.id,
      status:       axiosErr?.response?.status,
      responseData: axiosErr?.response?.data,
      error:        getErrorMessage(error),
    });
    return false;
  }
}
