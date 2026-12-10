import { Request, Response } from 'express';
import {
  getEmailCampaignByLeadType,
  updateEmailCampaignByLeadType,
} from '../../db/mql-sequences';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface CampaignConfigRow {
  lead_type: string;
  instantly_campaign_id: string | null;
  campaign_name: string | null;
}

export async function getCampaignConfig(req: Request, res: Response): Promise<void> {
  try {
    const [newCampaign, existingCampaign] = await Promise.all([
      getEmailCampaignByLeadType('new'),
      getEmailCampaignByLeadType('existing'),
    ]);

    const data: CampaignConfigRow[] = [
      {
        lead_type: 'new',
        instantly_campaign_id: newCampaign?.instantly_campaign_id ?? null,
        campaign_name: newCampaign?.campaign_name ?? null,
      },
      {
        lead_type: 'existing',
        instantly_campaign_id: existingCampaign?.instantly_campaign_id ?? null,
        campaign_name: existingCampaign?.campaign_name ?? null,
      },
    ];

    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getCampaignConfig handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function updateCampaignConfig(req: Request, res: Response): Promise<void> {
  try {
    const leadType = req.params['leadType'];
    const body = req.body as Record<string, unknown>;
    const campaignId = body['instantly_campaign_id'];
    const campaignName = typeof body['campaign_name'] === 'string' ? body['campaign_name'] : undefined;

    if (leadType !== 'new' && leadType !== 'existing') {
      res.status(400).json({
        success: false,
        error: 'leadType must be "new" or "existing"',
      });
      return;
    }

    if (typeof campaignId !== 'string' || campaignId.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'instantly_campaign_id is required and must be a non-empty string',
      });
      return;
    }

    await updateEmailCampaignByLeadType(leadType, campaignId.trim(), campaignName);

    logger.info('updateCampaignConfig', { leadType, campaignId });
    res.json({ success: true, data: null });
  } catch (error: unknown) {
    logger.error('updateCampaignConfig handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
