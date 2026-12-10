import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { cached, CACHE_KEYS, TTL } from '../../utils/cache';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function fetchSmsStats() {
  const { data, error } = await supabase.rpc('mql_get_sms_analytics', {});
  if (error) throw new Error(getErrorMessage(error));
  return Array.isArray(data) ? data[0] : data;
}

async function fetchCallStats() {
  const { data, error } = await supabase.rpc('mql_get_call_analytics', {});
  if (error) throw new Error(getErrorMessage(error));
  return Array.isArray(data) ? data[0] : data;
}

async function fetchInstantlyStats() {
  const apiKey = process.env.INSTANTLY_API_KEY;
  if (!apiKey) throw new Error('INSTANTLY_API_KEY not configured');

  const { data: seqData, error: seqError } = await supabase
    .from('mql_email_sequences')
    .select('instantly_campaign_id, campaign_name')
    .not('instantly_campaign_id', 'is', null)
    .limit(1);

  if (seqError) throw new Error(getErrorMessage(seqError));

  type SeqRow = { instantly_campaign_id: string; campaign_name: string };
  const campaignId   = (seqData as SeqRow[])?.[0]?.instantly_campaign_id;
  const campaignName = (seqData as SeqRow[])?.[0]?.campaign_name;

  if (!campaignId) return null;

  const [summaryRes, campaignRes] = await Promise.allSettled([
    axios.get('https://api.instantly.ai/api/v2/analytics/campaign/summary', {
      params: { campaign_id: campaignId },
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 10000,
    }),
    axios.get(`https://api.instantly.ai/api/v2/campaigns/${campaignId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: 10000,
    }),
  ]);

  return {
    campaign_id:   campaignId,
    campaign_name: campaignName ?? 'MQL Campaign',
    summary:  summaryRes.status  === 'fulfilled' ? summaryRes.value.data  : null,
    campaign: campaignRes.status === 'fulfilled' ? campaignRes.value.data : null,
  };
}

export async function getSmsAnalytics(_req: Request, res: Response): Promise<void> {
  try {
    const data = await cached(CACHE_KEYS.SMS_ANALYTICS, TTL.ANALYTICS, fetchSmsStats);
    res.json({ success: true, data: data ?? null });
  } catch (error: unknown) {
    logger.error('getSmsAnalytics failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getCallAnalytics(_req: Request, res: Response): Promise<void> {
  try {
    const data = await cached(CACHE_KEYS.CALL_ANALYTICS, TTL.ANALYTICS, fetchCallStats);
    res.json({ success: true, data: data ?? null });
  } catch (error: unknown) {
    logger.error('getCallAnalytics failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getDbEmailAnalytics(_req: Request, res: Response): Promise<void> {
  try {
    const data = await cached(CACHE_KEYS.DB_EMAIL_ANALYTICS, TTL.ANALYTICS, async () => {
      const { data: rows, error } = await supabase.rpc('mql_get_db_email_analytics', {});
      if (error) throw new Error(getErrorMessage(error));
      return rows ?? null;
    });
    res.json({ success: true, data: data ?? null });
  } catch (error: unknown) {
    logger.error('getDbEmailAnalytics failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getMqlOutreachAnalytics(req: Request, res: Response): Promise<void> {
  const leadType = typeof req.query['lead_type'] === 'string' ? req.query['lead_type'] : 'all';
  const cacheKey = CACHE_KEYS.MQL_OUTREACH_ANALYTICS(leadType);
  try {
    const data = await cached(cacheKey, TTL.ANALYTICS, async () => {
      const rpcParams: Record<string, unknown> = {};
      if (leadType === 'mql' || leadType === 'cold') rpcParams['p_lead_type'] = leadType;
      const { data: rows, error } = await supabase.rpc('mql_get_outreach_analytics_by_type', rpcParams);
      if (error) throw new Error(getErrorMessage(error));
      return rows ?? null;
    });
    res.json({ success: true, data: data ?? null });
  } catch (error: unknown) {
    logger.error('getMqlOutreachAnalytics failed', { error, leadType });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getInstantlyAnalytics(_req: Request, res: Response): Promise<void> {
  try {
    const apiKey = process.env.INSTANTLY_API_KEY;
    if (!apiKey) { res.status(500).json({ success: false, error: 'INSTANTLY_API_KEY not configured' }); return; }
    const data = await cached(CACHE_KEYS.INSTANTLY_ANALYTICS, TTL.INSTANTLY, fetchInstantlyStats);
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getInstantlyAnalytics failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
