import { Request, Response } from 'express';
import { getLogsPaginated } from '../../db/mql-logs';
import { cached, CACHE_KEYS, TTL } from '../../utils/cache';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function parseIntParam(value: unknown, fallback: number): number {
  const parsed = parseInt(String(value), 10);
  return isNaN(parsed) ? fallback : parsed;
}

function parseDateParam(value: unknown): Date | undefined {
  if (!value || typeof value !== 'string') return undefined;
  const d = new Date(value);
  return isNaN(d.getTime()) ? undefined : d;
}

/** Accept both camelCase and snake_case for a query param. */
function pickQuery(q: Record<string, unknown>, camel: string, snake: string): string | undefined {
  const val = q[camel] ?? q[snake];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

export async function getLogs(req: Request, res: Response): Promise<void> {
  try {
    const page       = parseIntParam(req.query['page'], 1);
    const limit      = Math.min(parseIntParam(req.query['limit'], 25), 100); // cap at 100
    const leadId     = pickQuery(req.query, 'leadId',     'lead_id');
    const actionType = pickQuery(req.query, 'actionType', 'action_type');
    const status     = pickQuery(req.query, 'status',     'status');
    const search     = pickQuery(req.query, 'search',     'search');
    const dateFrom   = parseDateParam(pickQuery(req.query, 'dateFrom', 'date_from'));
    const dateTo     = parseDateParam(pickQuery(req.query, 'dateTo',   'date_to'));

    const filterKey  = JSON.stringify({ leadId, actionType, status, search, dateFrom, dateTo });
    const cacheKey   = CACHE_KEYS.LOGS(page, filterKey);

    const { logs, total } = await cached(cacheKey, TTL.LOGS, () =>
      getLogsPaginated({ page, limit, leadId, actionType, status, dateFrom, dateTo, search }),
    );

    res.json({ success: true, data: logs, total, page, limit });
  } catch (error: unknown) {
    logger.error('getLogs handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
