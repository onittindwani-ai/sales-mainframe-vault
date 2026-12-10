import { Request, Response } from 'express';
import { getDashboardStats as fetchDashboardStats } from '../../db/mql-logs';
import { cached, cacheDel, CACHE_KEYS, TTL } from '../../utils/cache';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getDashboardStats(req: Request, res: Response): Promise<void> {
  try {
    const leadType = typeof req.query['lead_type'] === 'string' ? req.query['lead_type'] : undefined;
    const cacheKey = leadType ? `${CACHE_KEYS.DASHBOARD_STATS}:${leadType}` : CACHE_KEYS.DASHBOARD_STATS;
    const stats = await cached(
      cacheKey,
      TTL.DASHBOARD,
      () => fetchDashboardStats(leadType),
    );
    res.json({ success: true, data: stats });
  } catch (error: unknown) {
    logger.error('getDashboardStats handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

/** Call after any outreach action to bust the dashboard cache. */
export async function bustDashboardCache(): Promise<void> {
  await cacheDel(CACHE_KEYS.DASHBOARD_STATS);
}
