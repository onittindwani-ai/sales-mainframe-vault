import axios from 'axios';
import { insertClosedLostLog } from '../db/closed-lost-logs';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';

// ── Default campaign ID ───────────────────────────────────────────────────────
// Override via env var CLOSED_LOST_INSTANTLY_CAMPAIGN_ID
const DEFAULT_CAMPAIGN_ID = '0000000-0000-0000-0000-000000000002';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClosedLostLeadForEmail {
  id: string;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
  cl_last_name?: string | null;
}

export interface ClosedLostEmailSequences {
  email1_subject: string;
  email1_body: string;
  email2_body: string;
  email3_body: string;
  email4_body: string;
}

// ── Enroll in Instantly ───────────────────────────────────────────────────────

async function enrollInInstantly(
  lead: ClosedLostLeadForEmail,
  sequences: ClosedLostEmailSequences,
): Promise<boolean> {
  const apiKey    = process.env.INSTANTLY_API_KEY;
  const campaignId = process.env.CLOSED_LOST_INSTANTLY_CAMPAIGN_ID ?? DEFAULT_CAMPAIGN_ID;

  if (!apiKey) {
    logger.warn('enrollClosedLostInInstantly: missing INSTANTLY_API_KEY', { leadId: lead.id });
    return false;
  }
  if (!lead.email) {
    logger.warn('enrollClosedLostInInstantly: lead has no email', { leadId: lead.id });
    return false;
  }

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName  = lead.cl_last_name ?? nameParts.slice(1).join(' ');

  const payload = {
    campaign:              campaignId,
    email:                 lead.email,
    first_name:            firstName,
    last_name:             lastName,
    company_name:          lead.company_name ?? '',
    skip_if_in_workspace:  false,
    skip_if_in_campaign:   true,
    skip_if_in_list:       true,
    custom_variables: {
      email_1_subject: sequences.email1_subject,
      email_1_body:    sequences.email1_body,
      email_2_body:    sequences.email2_body,
      email_3_body:    sequences.email3_body,
      email_4_body:    sequences.email4_body,
    },
  };

  logger.info('enrollClosedLostInInstantly: enrolling', {
    leadId: lead.id, email: lead.email, campaignId,
  });

  assertSystemActive('closed-lost-emails:enrollClosedLostInInstantly');
  try {
    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );
    logger.info('enrollClosedLostInInstantly: success', {
      leadId: lead.id, status: response.status,
    });
    return true;
  } catch (error: unknown) {
    const axiosErr = error as { response?: { status?: number; data?: unknown } };
    logger.error('enrollClosedLostInInstantly failed', {
      leadId:       lead.id,
      status:       axiosErr?.response?.status,
      responseData: axiosErr?.response?.data,
      error:        getErrorMessage(error),
    });
    return false;
  }
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function enrollClosedLostInInstantly(
  lead: ClosedLostLeadForEmail,
  sequences: ClosedLostEmailSequences,
  stepKey: string,
): Promise<void> {
  // Only email_1 triggers an actual Instantly API call
  // email_2/3/4 are handled automatically by Instantly as follow-up steps
  if (stepKey === 'email_1') {
    const enrolled = await enrollInInstantly(lead, sequences);
    await insertClosedLostLog({
      lead_id:  lead.id,
      step_key: stepKey,
      channel:  'email',
      status:   enrolled ? 'enrolled' : 'enrollment_failed',
      metadata: { campaignId: process.env.CLOSED_LOST_INSTANTLY_CAMPAIGN_ID ?? DEFAULT_CAMPAIGN_ID },
    });
    if (!enrolled) {
      throw new Error(`enrollClosedLostInInstantly: Instantly API enrollment failed for lead ${lead.id}`);
    }
  } else {
    // Subsequent emails are handled by Instantly internally
    logger.info('enrollClosedLostInInstantly: step handled_by_instantly', { leadId: lead.id, stepKey });
    await insertClosedLostLog({
      lead_id:  lead.id,
      step_key: stepKey,
      channel:  'email',
      status:   'handled_by_instantly',
      metadata: { note: 'Instantly manages follow-up emails automatically' },
    });
  }
}
