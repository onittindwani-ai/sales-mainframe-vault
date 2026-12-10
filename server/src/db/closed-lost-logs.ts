import { supabase } from './client';
import { logger } from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClosedLostOutreachLog {
  id?: string;
  lead_id: string;
  step_key: string | null;
  channel: string | null;
  status: string;
  error_message?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Insert log ────────────────────────────────────────────────────────────────

export async function insertClosedLostLog(log: ClosedLostOutreachLog): Promise<void> {
  const { error } = await supabase.from('closed_lost_outreach_logs').insert({
    lead_id:       log.lead_id,
    step_key:      log.step_key,
    channel:       log.channel,
    status:        log.status,
    error_message: log.error_message ?? null,
    metadata:      log.metadata ?? null,
  });
  if (error) {
    logger.warn('insertClosedLostLog failed (non-fatal)', { leadId: log.lead_id, error: getErrorMessage(error) });
  }
}

// ── Count dials today (excludes failed + rate-limit skips) ───────────────────

export async function countDialsToday(leadId: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count, error } = await supabase
    .from('closed_lost_outreach_logs')
    .select('id', { count: 'exact', head: true })
    .eq('lead_id', leadId)
    .eq('channel', 'call')
    .neq('status', 'failed')
    .neq('status', 'skipped_daily_limit')
    .gte('created_at', startOfDay.toISOString());

  if (error) {
    logger.warn('countDialsToday failed - treating as cap reached (fail-safe)', { leadId, error: getErrorMessage(error) });
    return Infinity;
  }
  return count ?? 0;
}

// ── Count SMS sent today (excludes failed + rate-limit skips) ────────────────

export async function countSmsToday(leadId: string): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { count, error } = await supabase
    .from('closed_lost_outreach_logs')
    .select('id', { count: 'exact', head: true })
    .eq('lead_id', leadId)
    .eq('channel', 'sms')
    .neq('status', 'failed')
    .neq('status', 'skipped_daily_limit')
    .neq('status', 'skipped_no_body')
    .gte('created_at', startOfDay.toISOString());

  if (error) {
    logger.warn('countSmsToday failed - treating as cap reached (fail-safe)', { leadId, error: getErrorMessage(error) });
    return Infinity;
  }
  return count ?? 0;
}

// ── Get logs ──────────────────────────────────────────────────────────────────

export async function getClosedLostLogs(
  leadId?: string,
  limit = 100,
  offset = 0,
): Promise<ClosedLostOutreachLog[]> {
  let query = supabase
    .from('closed_lost_outreach_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);
  if (leadId) query = query.eq('lead_id', leadId);
  const { data, error } = await query;
  if (error) {
    logger.error('getClosedLostLogs failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as ClosedLostOutreachLog[]) ?? [];
}
