import axios from 'axios';
import { logger } from '../utils/logger';
import { assertSystemActive } from '../utils/system-guard';

const ONE_PAGER_CAMPAIGN_ID =
  process.env.ONE_PAGER_INSTANTLY_CAMPAIGN_ID ?? '00000000-0000-0000-0000-000000000007';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface BookedLeadForOnePager {
  id: string;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
}

/**
 * Enroll a freshly-booked lead in the post-booking information Instantly campaign.
 * Called after every successful appointment booking across all channels.
 * skip_if_in_campaign: true guarantees idempotency - duplicate calls are safe no-ops.
 */
export async function enrollBookedLeadInOnePagerCampaign(lead: BookedLeadForOnePager): Promise<void> {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) {
    logger.warn('enrollBookedLeadInOnePagerCampaign: missing INSTANTLY_API_KEY', { leadId: lead.id });
    return;
  }

  if (!lead.email) {
    logger.warn('enrollBookedLeadInOnePagerCampaign: lead has no email, skipping', { leadId: lead.id });
    return;
  }

  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const firstName = nameParts[0] ?? '';
  const lastName  = nameParts.slice(1).join(' ');

  const payload = {
    campaign:             ONE_PAGER_CAMPAIGN_ID,
    email:                lead.email,
    first_name:           firstName,
    last_name:            lastName,
    company_name:         lead.company_name ?? '',
    skip_if_in_workspace: false,
    skip_if_in_campaign:  true,
    skip_if_in_list:      true,
    custom_variables: {
      first_name:   firstName,
      company_name: lead.company_name ?? '',
    },
  };

  logger.info('enrollBookedLeadInOnePagerCampaign: enrolling', {
    leadId: lead.id,
    email:  lead.email,
    campaign: ONE_PAGER_CAMPAIGN_ID,
  });

  assertSystemActive('booking-instantly:enrollBookedLeadInOnePagerCampaign');

  try {
    const response = await axios.post(
      'https://api.instantly.ai/api/v2/leads',
      payload,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );
    logger.info('enrollBookedLeadInOnePagerCampaign: success', {
      leadId: lead.id,
      status: response.status,
    });
  } catch (error: unknown) {
    const axiosErr = error as { response?: { status?: number; data?: unknown } };
    logger.error('enrollBookedLeadInOnePagerCampaign: failed', {
      leadId:       lead.id,
      status:       axiosErr?.response?.status,
      responseData: axiosErr?.response?.data,
      error:        getErrorMessage(error),
    });
    // Non-fatal - do not throw, booking flow must complete cleanly
  }
}
