import { Request, Response } from 'express';
import { getLeadsPaginated, getLeadDetail } from '../../db/leads';
import { getLeadLogs } from '../../db/mql-logs';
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

export async function getLeads(req: Request, res: Response): Promise<void> {
  try {
    const page = parseIntParam(req.query['page'], 1);
    const limit = parseIntParam(req.query['limit'], 25);
    const rawStatus = req.query['status'];
    const status = typeof rawStatus === 'string' && rawStatus !== '' ? rawStatus : undefined;
    const dateFrom = parseDateParam(req.query['dateFrom']);
    const dateTo = parseDateParam(req.query['dateTo']);
    const rawSearch = req.query['search'];
    const search = typeof rawSearch === 'string' && rawSearch !== '' ? rawSearch : undefined;
    const rawLeadType = req.query['lead_type'];
    const leadType = typeof rawLeadType === 'string' && rawLeadType !== '' ? rawLeadType : undefined;

    const { leads, total } = await getLeadsPaginated({
      page,
      limit,
      status,
      dateFrom,
      dateTo,
      search,
      leadType,
    });

    res.json({ success: true, data: leads, total, page, limit });
  } catch (error: unknown) {
    logger.error('getLeads handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function getLeadById(req: Request, res: Response): Promise<void> {
  try {
    const rawId = req.params['id'];
    const id = Array.isArray(rawId) ? rawId[0] : rawId;

    if (!id) {
      res.status(400).json({ success: false, error: 'Missing lead id' });
      return;
    }

    const [lead, logs] = await Promise.all([
      getLeadDetail(id),
      getLeadLogs(id),
    ]);

    if (!lead) {
      res.status(404).json({ success: false, error: 'Lead not found' });
      return;
    }

    res.json({ success: true, data: { lead, logs } });
  } catch (error: unknown) {
    logger.error('getLeadById handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
