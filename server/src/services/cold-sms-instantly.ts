import axios from 'axios';
import { logger } from '../utils/logger';
import { coldLog } from '../utils/cold-leads-logger';
import { assertSystemActive } from '../utils/system-guard';

const COLD_INSTANTLY_CAMPAIGN_ID = process.env.COLD_INSTANTLY_CAMPAIGN_ID ?? '00000000-0000-0000-0000-000000000005';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface ColdLeadForInstantly {
  id: string;
  email: string | null;
  phone: string | null;
  contact_name: string | null;
  company_name: string | null;
}

/**
 * Add a cold lead to the Instantly follow-up email campaign.
 * Called when:
 *   1. All 3 cold SMS messages sent and lead never replied.
 *   2. All 3 chatback follow-ups sent and lead still hasn't replied.
 *
 * Only one custom_variable: company_name (as configured in the campaign).
 */
export async function enrollColdLeadInInstantly(lead: ColdLeadForInstantly): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) {
    logger.warn('enrollColdLeadInInstantly: missing INSTANTLY_API_KEY', { leadId: lead.id });
    return;
  }

  if (!lead.email) {
    logger.warn('enrollColdLeadInInstantly: lead has no email, skipping', { leadId: lead.id });
    return;
  }

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName = nameParts.slice(1).join(' ');

  const payload = {
    campaign: COLD_INSTANTLY_CAMPAIGN_ID,
    email: lead.email,
    first_name: firstName,
    last_name: lastName,
    company_name: lead.company_name ?? '',
    skip_if_in_workspace: false,
    skip_if_in_campaign: true,
    skip_if_in_list: true,
    custom_variables: {
      company_name: lead.company_name ?? '',
    },
  };

  logger.info('enrollColdLeadInInstantly: enrolling', { leadId: lead.id, email: lead.email, payload });

  coldLog({
    leadId: lead.id,
    leadEmail: lead.email,
    eventType: 'instantly_enroll_attempt',
    channel: 'email',
    direction: 'outbound',
    httpMethod: 'POST',
    httpEndpoint: 'https://api.instantly.ai/api/v2/leads',
    httpRequestBody: payload,
  });

  assertSystemActive('cold-sms-instantly:enrollColdInInstantly');
  try {
    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );
    logger.info('enrollColdLeadInInstantly: success', {
      leadId: lead.id,
      status: response.status,
      data: response.data,
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'instantly_enroll_success',
      channel: 'email',
      direction: 'outbound',
      status: 'success',
      httpMethod: 'POST',
      httpEndpoint: 'https://api.instantly.ai/api/v2/leads',
      httpResponseStatus: response.status,
      httpResponseBody: response.data as Record<string, unknown>,
      metadata: { campaign_id: COLD_INSTANTLY_CAMPAIGN_ID },
    });
  } catch (error: unknown) {
    const axiosErr = error as { response?: { status?: number; data?: unknown } };
    logger.error('enrollColdLeadInInstantly failed', {
      leadId: lead.id,
      status: axiosErr?.response?.status,
      responseData: axiosErr?.response?.data,
      error: getErrorMessage(error),
    });
    coldLog({
      leadId: lead.id,
      leadEmail: lead.email,
      eventType: 'instantly_enroll_failed',
      channel: 'email',
      direction: 'outbound',
      status: 'failed',
      httpMethod: 'POST',
      httpEndpoint: 'https://api.instantly.ai/api/v2/leads',
      httpResponseStatus: axiosErr?.response?.status ?? null,
      httpResponseBody: axiosErr?.response?.data as Record<string, unknown> | undefined,
      errorMessage: getErrorMessage(error),
    });
    // Non-fatal - do not throw, cold SMS flow should still complete cleanly
  }
}
