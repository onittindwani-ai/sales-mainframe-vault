import { supabase } from './client';
import { logger } from '../utils/logger';

export interface LogParams {
  leadId: string;
  leadPhone?: string;
  leadEmail?: string;
  leadName?: string;
  actionType: 'call' | 'sms' | 'email';
  sequenceStep: string;
  status: 'sent' | 'failed' | 'skipped' | 'no_answer';
  ultravoxCallId?: string;
  telnyxMessageId?: string;
  instantlyLeadId?: string;
  rawResponse?: Record<string, unknown>;
  errorMessage?: string;
}

export interface LogRow {
  id: string;
  lead_id: string;
  lead_phone: string | null;
  lead_email: string | null;
  lead_name: string | null;
  action_type: string;
  sequence_step: string;
  status: string;
  ultravox_call_id: string | null;
  telnyx_message_id: string | null;
  instantly_lead_id: string | null;
  error_message: string | null;
  triggered_at: string;
  total_count?: string;
}

export interface DashboardStats {
  active_leads: string;
  completed_leads: string;
  calls_sent_today: string;
  sms_sent_today: string;
  emails_sent_today: string;
  replies_received: string;
  errors_today: string;
  total_sent_today: string;
}

export interface LogQueryParams {
  page?: number;
  limit?: number;
  leadId?: string;
  actionType?: string;
  status?: string;
  dateFrom?: Date;
  dateTo?: Date;
  search?: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function logOutreachAttempt(params: LogParams): Promise<string> {
  const {
    leadId,
    leadPhone,
    leadEmail,
    leadName,
    actionType,
    sequenceStep,
    status,
    ultravoxCallId,
    telnyxMessageId,
    instantlyLeadId,
    rawResponse,
    errorMessage,
  } = params;

  logger.debug('logOutreachAttempt', { leadId, actionType, sequenceStep, status });

  // p_lead_phone, p_lead_email, p_lead_name are required (no DEFAULT) in the RPC -
  // always include them, passing null when not provided to avoid PGRST202 signature mismatch.
  const rpcParams: Record<string, unknown> = {
    p_lead_id: leadId,
    p_action_type: actionType,
    p_sequence_step: sequenceStep,
    p_status: status,
    p_lead_phone: leadPhone ?? null,
    p_lead_email: leadEmail ?? null,
    p_lead_name: leadName ?? null,
  };
  if (ultravoxCallId !== undefined) rpcParams['p_ultravox_call_id'] = ultravoxCallId;
  if (telnyxMessageId !== undefined) rpcParams['p_telnyx_message_id'] = telnyxMessageId;
  if (instantlyLeadId !== undefined) rpcParams['p_instantly_lead_id'] = instantlyLeadId;
  if (rawResponse !== undefined) rpcParams['p_raw_response'] = rawResponse;
  if (errorMessage !== undefined) rpcParams['p_error_message'] = errorMessage;

  const { data, error } = await supabase.rpc('mql_log_outreach_attempt', rpcParams);
  if (error) {
    logger.error('logOutreachAttempt failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
  return data as string;
}

export async function getLogsPaginated(
  params: LogQueryParams,
): Promise<{ logs: LogRow[]; total: number }> {
  const {
    page = 1,
    limit = 25,
    leadId,
    actionType,
    status,
    dateFrom,
    dateTo,
    search,
  } = params;

  logger.debug('getLogsPaginated', { page, limit });

  const rpcParams: Record<string, unknown> = {
    p_page: page,
    p_limit: limit,
  };
  if (leadId !== undefined) rpcParams['p_lead_id'] = leadId;
  if (actionType !== undefined) rpcParams['p_action_type'] = actionType;
  if (status !== undefined) rpcParams['p_status'] = status;
  if (dateFrom !== undefined) rpcParams['p_date_from'] = dateFrom.toISOString();
  if (dateTo !== undefined) rpcParams['p_date_to'] = dateTo.toISOString();
  if (search !== undefined) rpcParams['p_search'] = search;

  const { data, error } = await supabase.rpc('mql_get_logs_paginated', rpcParams);
  if (error) {
    logger.error('getLogsPaginated failed', { error });
    throw new Error(getErrorMessage(error));
  }

  const rows = (data as LogRow[]) ?? [];
  const total = rows.length > 0 ? parseInt(rows[0].total_count ?? '0', 10) : 0;
  return { logs: rows, total };
}

export async function getLeadLogs(
  leadId: string,
  limit?: number,
): Promise<LogRow[]> {
  logger.debug('getLeadLogs', { leadId, limit });
  const params: Record<string, unknown> = { p_lead_id: leadId };
  if (limit !== undefined) params['p_limit'] = limit;

  const { data, error } = await supabase.rpc('mql_get_lead_logs', params);
  if (error) {
    logger.error('getLeadLogs failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
  return (data as LogRow[]) ?? [];
}

export async function getDashboardStats(leadType?: string): Promise<DashboardStats> {
  logger.debug('getDashboardStats', { leadType });
  const rpcParams: Record<string, unknown> = {};
  if (leadType !== undefined) rpcParams['p_lead_type'] = leadType;
  const { data, error } = await supabase.rpc('mql_get_dashboard_stats', rpcParams);
  if (error) {
    logger.error('getDashboardStats failed', { error });
    throw new Error(getErrorMessage(error));
  }
  const result = Array.isArray(data) ? data[0] : data;
  return result as DashboardStats;
}
