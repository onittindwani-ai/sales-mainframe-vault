import { supabase } from './client';
import { logger } from '../utils/logger';

export interface OutreachStep {
  step: number;
  action: string;
  scheduled_at_local: string;
  offset_minutes?: number;
  notes?: string;
}

export interface OutreachPlan {
  full_schedule: OutreachStep[];
}

export interface Lead {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  location: string | null;
  outreach_plan: OutreachPlan | null;
  next_outreach_json: string | null;
  next_outreach_at: string | null;
  outreach_status: string | null;
  mql_current_step: string | null;
  hubspot_contact_vid: string | null;
  hubspotContactSummary: string | null;
  last_sms_sent: string | null;
  sms_messages_sent: string | null;
  leadlist_used: string | null;
  hubspot_contact_url: string | null;
  exactLocationToUseForSms: string | null;
  website: string | null;
  personal_phone_number: string | null;
  first_call_or_second: number | null;
  mqlLeadNewOrExisting: string | null;
  // Call tracking
  status: string | null;
  voice_used: string | null;
  first_call_sent_or_not: boolean | null;
  first_call_sent_at: string | null;
  all_calls_sent_timestamps: string[] | null;
  last_called_at: string | null;
  call_summary: string | null;
  followup_call_human_pickup_detected: boolean | null;
  followup_lock: boolean | null;
  // Appointment tracking
  appointment_booked_for: string | null;
  appointment_booked_for_hubspot_tz: string | null;
  hubspot_meeting_link: string | null;
  appointment_noshow_followup_sequence_active: boolean | null;
  followup_attempt_count: number | null;
  // Email tracking
  instantly_lead_id: string | null;
  email_replied_to: boolean | null;
  replied_to_emails_count: number | null;
  last_reply_from_lead: string | null;
  // SMS tracking
  sms_replied_to_or_not: boolean | null;
  last_sms_reply_received_text: string | null;
  last_message_replied_to: string | null;
  // General
  error_details: string | null;
  lead_type: string | null;
  lead_campaign_type: string | null;
  // Booking link tracking
  booking_link_sent: boolean | null;
  booking_link_sent_at: string | null;
  booking_follow_up_count: number | null;
  booking_last_follow_up_at: string | null;
  hubspot_poll_done: boolean | null;
  booking_deactivated: boolean | null;
  booking_link_channel: string | null;
  // Chatback follow-up tracking
  chatback_followup_active: boolean | null;
  chatback_last_outbound_at: string | null;
  chatback_followup_count: number | null;
  chatback_last_followup_at: string | null;
  chatback_followup_channel: string | null;
  chatback_reply_uuid: string | null;
  chatback_reply_eaccount: string | null;
  // Appointment SMS reminders (one-way, no chatback)
  appt_sms_24h_sent_at: string | null;
  appt_sms_2h_sent_at: string | null;
  // Emergency pause
  outreach_paused: boolean | null;
  outreach_paused_at: string | null;
}

export interface LeadRow {
  id: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  location: string | null;
  outreach_status: string | null;
  mql_current_step: string | null;
  mql_server_status: string | null;
  next_outreach_at: string | null;
  last_outreach_at: string | null;
  mql_completed_at: string | null;
  leadlist_used: string | null;
  hubspot_contact_url: string | null;
  created_at: string;
  total_count: string;
}

export interface LeadQueryParams {
  page?: number;
  limit?: number;
  status?: string;
  dateFrom?: Date;
  dateTo?: Date;
  search?: string;
  leadType?: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function lockAndGetLeads(limit = 10): Promise<Lead[]> {
  logger.debug('lockAndGetLeads', { limit });
  const { data, error } = await supabase.rpc('mql_lock_and_get_leads', {
    p_limit: limit,
  });
  if (error) {
    logger.error('lockAndGetLeads failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as Lead[]) ?? [];
}

export async function advanceLeadOutreach(
  leadId: string,
  currentStep: string,
  nextJson: string,
  nextAt: Date,
  serverStatus?: string,
): Promise<void> {
  logger.debug('advanceLeadOutreach', { leadId, currentStep });
  const params: Record<string, unknown> = {
    p_lead_id: leadId,
    p_current_step: currentStep,
    p_next_outreach_json: nextJson,
    p_next_outreach_at: nextAt.toISOString(),
  };
  if (serverStatus !== undefined) {
    params['p_server_status'] = serverStatus;
  }
  const { error } = await supabase.rpc('mql_advance_lead_outreach', params);
  if (error) {
    logger.error('advanceLeadOutreach failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function releaseLeadLock(
  leadId: string,
  errorMessage?: string,
): Promise<void> {
  logger.debug('releaseLeadLock', { leadId, errorMessage });
  const params: Record<string, unknown> = { p_lead_id: leadId };
  if (errorMessage !== undefined) {
    params['p_error_message'] = errorMessage;
  }
  const { error } = await supabase.rpc('mql_release_lead_lock', params);
  if (error) {
    logger.error('releaseLeadLock failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function completeLeadOutreach(
  leadId: string,
  finalStep: string,
): Promise<void> {
  logger.debug('completeLeadOutreach', { leadId, finalStep });
  const { error } = await supabase.rpc('mql_complete_lead_outreach', {
    p_lead_id: leadId,
    p_final_step: finalStep,
  });
  if (error) {
    logger.error('completeLeadOutreach failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function updateLeadAfterSms(
  leadId: string,
  msg: string,
  from: string,
): Promise<void> {
  logger.debug('updateLeadAfterSms', { leadId });
  const { error } = await supabase.rpc('mql_update_lead_after_sms', {
    p_lead_id: leadId,
    p_message_content: msg,
    p_from_number: from,
  });
  if (error) {
    logger.error('updateLeadAfterSms failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function updateLeadAfterEmail(
  leadId: string,
  campaignId: string,
  instantlyLeadId: string,
  eaccount?: string,
): Promise<void> {
  logger.debug('updateLeadAfterEmail', { leadId, campaignId });
  const params: Record<string, unknown> = {
    p_lead_id: leadId,
    p_campaign_id: campaignId,
    p_instantly_lead_id: instantlyLeadId,
  };
  if (eaccount !== undefined) {
    params['p_eaccount'] = eaccount;
  }
  const { error } = await supabase.rpc('mql_update_lead_after_email', params);
  if (error) {
    logger.error('updateLeadAfterEmail failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function updateLeadAfterSmsReply(
  leadId: string,
  inbound: string,
  aiReply: string,
): Promise<void> {
  logger.debug('updateLeadAfterSmsReply', { leadId });
  const { error } = await supabase.rpc('mql_update_lead_after_sms_reply', {
    p_lead_id: leadId,
    p_inbound_message: inbound,
    p_ai_reply: aiReply,
  });
  if (error) {
    logger.error('updateLeadAfterSmsReply failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function updateLeadAfterEmailReply(
  leadId: string,
  inbound: string,
): Promise<void> {
  logger.debug('updateLeadAfterEmailReply', { leadId });
  const { error } = await supabase.rpc('mql_update_lead_after_email_reply', {
    p_lead_id: leadId,
    p_inbound_message: inbound,
  });
  if (error) {
    logger.error('updateLeadAfterEmailReply failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function getLeadsPaginated(
  params: LeadQueryParams,
): Promise<{ leads: LeadRow[]; total: number }> {
  const { page = 1, limit = 25, status, dateFrom, dateTo, search, leadType } = params;
  logger.debug('getLeadsPaginated', { page, limit, status, leadType });

  const rpcParams: Record<string, unknown> = {
    p_page: page,
    p_limit: limit,
  };
  if (status !== undefined) rpcParams['p_status'] = status;
  if (dateFrom !== undefined) rpcParams['p_date_from'] = dateFrom.toISOString();
  if (dateTo !== undefined) rpcParams['p_date_to'] = dateTo.toISOString();
  if (search !== undefined) rpcParams['p_search'] = search;
  if (leadType !== undefined) rpcParams['p_lead_type'] = leadType;

  const { data, error } = await supabase.rpc(
    'mql_get_leads_paginated',
    rpcParams,
  );
  if (error) {
    logger.error('getLeadsPaginated failed', { error });
    throw new Error(getErrorMessage(error));
  }

  const rows = (data as LeadRow[]) ?? [];
  const total = rows.length > 0 ? parseInt(rows[0].total_count, 10) : 0;
  return { leads: rows, total };
}

export async function getLeadDetail(
  leadId: string,
): Promise<Record<string, unknown> | null> {
  logger.debug('getLeadDetail', { leadId });
  const { data, error } = await supabase.rpc('mql_get_lead_detail', {
    p_lead_id: leadId,
  });
  if (error) {
    logger.error('getLeadDetail failed', { leadId, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  return Array.isArray(data) ? (data[0] as Record<string, unknown>) : (data as Record<string, unknown>);
}
