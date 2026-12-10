import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function parseIntParam(v: unknown, fallback: number): number {
  const n = parseInt(String(v), 10);
  return isNaN(n) ? fallback : n;
}

export async function getCallLogs(req: Request, res: Response): Promise<void> {
  try {
    const page   = parseIntParam(req.query['page'], 1);
    const limit  = Math.min(parseIntParam(req.query['limit'], 25), 100);
    // Strip characters that have meaning inside a filter string.
    const search = typeof req.query['search'] === 'string' ? req.query['search'].replace(/[^\p{L}\p{N}@+ _.-]/gu, '').slice(0, 80) : '';
    const from   = (page - 1) * limit;

    let query = supabase
      .from('calls_data')
      .select(
        'id, call_id, lead_id, call_status, call_transcript, call_summary, ' +
        'call_made_at, total_duration_seconds, lead_phone_number, ' +
        'call_recording_url, first_call_or_second, call_type_normal_or_followup, created_at',
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range(from, from + limit - 1);

    if (search) {
      query = query.or(
        `lead_id.ilike.%${search}%,lead_phone_number.ilike.%${search}%,call_summary.ilike.%${search}%`,
      );
    }

    const { data, error, count } = await query;

    if (error) throw new Error(getErrorMessage(error));

    res.json({ success: true, data: data ?? [], total: count ?? 0, page, limit });
  } catch (e: unknown) {
    logger.error('getCallLogs failed', { error: getErrorMessage(e) });
    res.status(500).json({ success: false, error: getErrorMessage(e) });
  }
}
