import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { cached, cacheDel, CACHE_KEYS, TTL } from '../../utils/cache';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function parseIntParam(value: unknown, fallback: number): number {
  const parsed = parseInt(String(value), 10);
  return isNaN(parsed) ? fallback : parsed;
}

export async function getConversations(req: Request, res: Response): Promise<void> {
  try {
    const page    = parseIntParam(req.query['page'], 1);
    const limit   = parseIntParam(req.query['limit'], 25);
    const search  = typeof req.query['search']  === 'string' ? req.query['search']  : '';
    const channel = typeof req.query['channel'] === 'string' ? req.query['channel'] : '';
    const status   = typeof req.query['status']    === 'string' ? req.query['status']    : '';
    const leadType = typeof req.query['lead_type'] === 'string' ? req.query['lead_type'] : '';

    const cacheKey = CACHE_KEYS.CONVERSATIONS_LIST(channel, search, page, `${status}:${leadType}`);

    const rpcParams: Record<string, unknown> = { p_page: page, p_limit: limit };
    if (search)   rpcParams['p_search']    = search;
    if (channel)  rpcParams['p_channel']   = channel;
    if (status)   rpcParams['p_status']    = status;
    if (leadType) rpcParams['p_lead_type'] = leadType;

    const rows = await cached(cacheKey, TTL.CONVERSATIONS, async () => {
      const { data, error } = await supabase.rpc('mql_get_conversations_list', rpcParams);
      if (error) throw new Error(getErrorMessage(error));
      return (data as Record<string, unknown>[]) ?? [];
    });

    const total = rows.length > 0 ? parseInt(String(rows[0]['total_count'] ?? '0'), 10) : 0;
    res.json({ success: true, data: rows, total, page, limit });
  } catch (error: unknown) {
    logger.error('getConversations failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getLeadConversation(req: Request, res: Response): Promise<void> {
  try {
    const leadId = String(req.params['leadId'] ?? '');
    if (!leadId) { res.status(400).json({ success: false, error: 'leadId required' }); return; }

    const data = await cached(CACHE_KEYS.LEAD_CONV(leadId), TTL.CONVERSATIONS, async () => {
      const { data: rows, error } = await supabase.rpc('mql_get_lead_conversation', { p_lead_id: leadId });
      if (error) throw new Error(getErrorMessage(error));
      return rows ?? [];
    });

    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getLeadConversation failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getLeadCalls(req: Request, res: Response): Promise<void> {
  try {
    const leadId = String(req.params['leadId'] ?? '');
    if (!leadId) { res.status(400).json({ success: false, error: 'leadId required' }); return; }

    const data = await cached(CACHE_KEYS.LEAD_CALLS(leadId), TTL.CONVERSATIONS, async () => {
      const { data: rows, error } = await supabase.rpc('mql_get_lead_calls', { p_lead_id: leadId });
      if (error) throw new Error(getErrorMessage(error));
      return rows ?? [];
    });

    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getLeadCalls failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

/** Bust conversation cache for a lead after new messages arrive. */
export async function bustConversationCache(leadId: string): Promise<void> {
  await cacheDel(CACHE_KEYS.LEAD_CONV(leadId), CACHE_KEYS.LEAD_CALLS(leadId));
}
