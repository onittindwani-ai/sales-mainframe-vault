import axios from "axios";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

export const apiClient = axios.create({
  baseURL: `${API_BASE}/api`,
  headers: { "Content-Type": "application/json" },
  timeout: 15000,
});

// ── Types ────────────────────────────────────────────────────────────────────

export interface DashboardData {
  active_leads: number;
  completed_leads: number;
  calls_sent_today: number;
  sms_sent_today: number;
  emails_sent_today: number;
  replies_received: number;
  errors_today: number;
  total_sent_today: number;
}

export interface Lead {
  id: string | number;
  first_name: string;
  last_name: string;
  company_name: string;
  phone: string;
  email: string;
  current_step: number | string;
  status: string;
  next_outreach_at: string | null;
  created_at: string;
  location?: string;
  rep_name?: string;
  mql_lead_new_or_existing?: string | null;
  [key: string]: unknown;
}

export interface LeadLog {
  id: string | number;
  lead_id: string | number;
  action_type: string;
  sequence_key: string;
  status: string;
  error_message?: string | null;
  created_at: string;
  [key: string]: unknown;
}

export interface LeadDetail {
  lead: Lead;
  logs: LeadLog[];
}

export interface LeadsResponse {
  success: boolean;
  data: Lead[];
  total: number;
  page: number;
  limit: number;
}

export interface SmsSequence {
  id: string | number;
  sequence_key: string;
  message_template: string;
  is_active: boolean;
  notes: string;
}

export interface EmailSequence {
  id: string | number;
  sequence_key: string;
  instantly_campaign_id: string;
  campaign_name: string;
  is_active: boolean;
  notes: string;
  lead_type: string;
}

export interface CampaignConfigRow {
  lead_type: string;
  instantly_campaign_id: string | null;
  campaign_name: string | null;
}

export interface CadenceStep {
  action: string;
  sequence_key?: string;
  [key: string]: unknown;
}

export interface CadenceDay {
  day: number;
  steps: CadenceStep[];
  [key: string]: unknown;
}

export interface CadenceWeek {
  week: number;
  days: CadenceDay[];
  [key: string]: unknown;
}

export interface CadenceSchedule {
  weeks: CadenceWeek[];
}

export interface CadenceData {
  cadence_name: string;
  schedule: CadenceSchedule;
}

export interface OutreachLog {
  id: string | number;
  lead_id: string;
  lead_name?: string | null;
  lead_email?: string | null;
  lead_phone?: string | null;
  action_type: string;
  sequence_step: string;
  status: string;
  error_message?: string | null;
  ultravox_call_id?: string | null;
  telnyx_message_id?: string | null;
  instantly_lead_id?: string | null;
  triggered_at: string;
  [key: string]: unknown;
}

export interface LogsResponse {
  success: boolean;
  data: OutreachLog[];
  total: number;
}

// ── API helpers ──────────────────────────────────────────────────────────────

export async function fetchDashboard(params?: { lead_type?: string }): Promise<DashboardData> {
  const res = await apiClient.get<{ success: boolean; data: DashboardData }>(
    "/analytics/dashboard",
    { params }
  );
  return res.data.data;
}

export async function fetchLeads(params: {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  lead_type?: string;
}): Promise<LeadsResponse> {
  const res = await apiClient.get<LeadsResponse>("/leads", { params });
  return res.data;
}

export async function fetchLead(id: string): Promise<LeadDetail> {
  const res = await apiClient.get<{ success: boolean; data: LeadDetail }>(
    `/leads/${id}`
  );
  return res.data.data;
}

export async function fetchSmsSequences(): Promise<SmsSequence[]> {
  const res = await apiClient.get<{ success: boolean; data: SmsSequence[] }>(
    "/sequences/sms"
  );
  return res.data.data;
}

export async function updateSmsSequence(
  key: string,
  body: Partial<Pick<SmsSequence, "message_template" | "is_active" | "notes">>
): Promise<void> {
  await apiClient.put(`/sequences/sms/${key}`, body);
}

export async function fetchEmailSequences(): Promise<EmailSequence[]> {
  const res = await apiClient.get<{ success: boolean; data: EmailSequence[] }>(
    "/sequences/email"
  );
  return res.data.data;
}

export async function updateEmailSequence(
  key: string,
  body: Partial<
    Pick<
      EmailSequence,
      "instantly_campaign_id" | "campaign_name" | "is_active" | "notes"
    >
  >
): Promise<void> {
  await apiClient.put(`/sequences/email/${key}`, body);
}

export async function fetchCadence(): Promise<CadenceData> {
  const res = await apiClient.get<{ success: boolean; data: CadenceData }>(
    "/cadence"
  );
  return res.data.data;
}

export async function updateCadence(data: { cadence_name: string; schedule: CadenceSchedule }): Promise<void> {
  await apiClient.put("/cadence", data);
}

export async function fetchLogs(params: {
  page?: number;
  limit?: number;
  action_type?: string;
  status?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<LogsResponse> {
  const res = await apiClient.get<LogsResponse>("/logs", { params });
  return res.data;
}

// ── Conversations ────────────────────────────────────────────────────────────

export interface ConversationRow {
  conversation_id: string;
  lead_id: string;
  lead_name: string;
  lead_email: string;
  lead_phone: string;
  company_name: string;
  has_sms: boolean;
  has_email: boolean;
  has_calls: boolean;
  sms_preview: string | null;
  email_preview: string | null;
  last_updated: string | null;
  total_count: number;
}

export interface ConversationDetail {
  conversation_id: string;
  lead_id: string;
  email_content: string | null;
  all_messages_content: string | null;
  call_transcript: string | null;
  audio_file_url: string | null;
  conversation_type: string | null;
  updated_at: string | null;
}

export interface LeadCall {
  call_id: string | null;
  call_status: string | null;
  call_transcript: string | null;
  call_summary: string | null;
  call_recording_url: string | null;
  call_made_at: string | null;
  total_duration_seconds: number | null;
  lead_phone_number: string | null;
  created_at: string;
}

export interface ConversationsResponse {
  success: boolean;
  data: ConversationRow[];
  total: number;
  page: number;
  limit: number;
}

export async function fetchConversations(params: {
  page?: number;
  limit?: number;
  search?: string;
  channel?: string;
  status?: string;
  lead_type?: string;
}): Promise<ConversationsResponse> {
  const res = await apiClient.get<ConversationsResponse>("/conversations", { params });
  return res.data;
}

export async function fetchLeadConversation(leadId: string): Promise<ConversationDetail[]> {
  const res = await apiClient.get<{ success: boolean; data: ConversationDetail[] }>(
    `/conversations/${leadId}`
  );
  return res.data.data;
}

export async function fetchLeadCalls(leadId: string): Promise<LeadCall[]> {
  const res = await apiClient.get<{ success: boolean; data: LeadCall[] }>(
    `/conversations/${leadId}/calls`
  );
  return res.data.data;
}

// ── Analytics ────────────────────────────────────────────────────────────────

export interface DailySmsDatum {
  date: string;
  sent: number;
  appointments: number;
  replies: number;
  interested: number;
}

export interface SmsAnalyticsData {
  total_messages_sent: number;
  total_appointments_booked: number;
  total_replies: number;
  total_interested: number;
  total_incorrect_contact_info: number;
  daily_data: DailySmsDatum[];
}

export interface DailyCallDatum {
  date: string;
  calls_sent: number;
  picked_up: number;
  appointments: number;
  voicemails: number;
  interested: number;
}

export interface CallAnalyticsData {
  total_calls_sent: number;
  total_calls_picked_up: number;
  total_appointments_booked: number;
  total_voicemails: number;
  total_interested: number;
  total_offer_rejected: number;
  total_not_picked_up: number;
  total_requested_callback: number;
  daily_data: DailyCallDatum[];
}

export interface InstantlyAnalyticsData {
  campaign_id: string;
  campaign_name: string;
  summary: Record<string, unknown> | null;
  campaign: Record<string, unknown> | null;
}

export async function fetchSmsAnalytics(): Promise<SmsAnalyticsData | null> {
  const res = await apiClient.get<{ success: boolean; data: SmsAnalyticsData | null }>("/analytics/sms");
  return res.data.data;
}

export async function fetchCallAnalytics(): Promise<CallAnalyticsData | null> {
  const res = await apiClient.get<{ success: boolean; data: CallAnalyticsData | null }>("/analytics/calls");
  return res.data.data;
}

export async function fetchInstantlyAnalytics(): Promise<InstantlyAnalyticsData | null> {
  const res = await apiClient.get<{ success: boolean; data: InstantlyAnalyticsData | null }>("/analytics/instantly");
  return res.data.data;
}

export interface DbEmailAnalyticsData {
  total_emails_sent: number;
  total_opened: number;
  total_replied: number;
  total_appointments: number;
  total_bounced: number;
  total_unsubscribed: number;
  total_clicks: number;
  total_email_meetings: number;
  total_records: number;
}

export async function fetchDbEmailAnalytics(): Promise<DbEmailAnalyticsData | null> {
  const res = await apiClient.get<{ success: boolean; data: DbEmailAnalyticsData | null }>("/analytics/email-db");
  return res.data.data;
}

export interface MqlOutreachDailyDatum {
  date: string;
  sms_sent: number;
  sms_failed: number;
  calls_sent: number;
  calls_failed: number;
  calls_no_answer: number;
}

export interface MqlOutreachAnalyticsData {
  sms_sent: number;
  sms_failed: number;
  calls_sent: number;
  calls_failed: number;
  calls_no_answer: number;
  daily_data: MqlOutreachDailyDatum[];
}

export async function fetchMqlOutreachAnalytics(params?: { lead_type?: string }): Promise<MqlOutreachAnalyticsData | null> {
  const res = await apiClient.get<{ success: boolean; data: MqlOutreachAnalyticsData | null }>(
    "/analytics/mql-outreach",
    { params }
  );
  return res.data.data;
}

// ── Server Logs ───────────────────────────────────────────────────────────────

export interface ServerLogLine {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug' | string;
  message: string;
  source: 'out' | 'error';
}

export interface ServerLogsResponse {
  success: boolean;
  data: ServerLogLine[];
  total: number;
}

export async function fetchServerLogs(params?: {
  lines?: number;
  type?: 'all' | 'out' | 'error';
  search?: string;
}): Promise<ServerLogsResponse> {
  const res = await apiClient.get<ServerLogsResponse>("/logs/server", { params });
  return res.data;
}

// ── Call Logs ─────────────────────────────────────────────────────────────────

export interface CallLogRow {
  id: string;
  call_id: string | null;
  lead_id: string | null;
  call_status: string | null;
  call_transcript: string | null;
  call_summary: string | null;
  call_made_at: string | null;
  total_duration_seconds: number | null;
  lead_phone_number: string | null;
  call_recording_url: string | null;
  first_call_or_second: number | null;
  call_type_normal_or_followup: string | null;
  created_at: string;
}

export interface CallLogsResponse {
  success: boolean;
  data: CallLogRow[];
  total: number;
  page: number;
  limit: number;
}

export async function fetchCallLogs(params: {
  page?: number;
  limit?: number;
  search?: string;
}): Promise<CallLogsResponse> {
  const res = await apiClient.get<CallLogsResponse>("/logs/calls", { params });
  return res.data;
}

// ── Campaign Config ───────────────────────────────────────────────────────────

export async function fetchCampaignConfig(): Promise<CampaignConfigRow[]> {
  const res = await apiClient.get<{ success: boolean; data: CampaignConfigRow[] }>('/campaign-config');
  return res.data.data;
}

export async function updateCampaignConfig(
  leadType: string,
  body: { instantly_campaign_id: string; campaign_name?: string },
): Promise<void> {
  await apiClient.put(`/campaign-config/${leadType}`, body);
}

// ── AI Prompt Templates ──────────────────────────────────────────────────────

export interface AiPromptTemplate {
  type: string;
  description: string;
  prompt_template: string;
  updated_at: string;
}

export async function fetchPromptTemplates(): Promise<AiPromptTemplate[]> {
  const res = await apiClient.get<{ success: boolean; data: AiPromptTemplate[] }>('/prompt-templates');
  return res.data.data;
}

export async function updatePromptTemplate(type: string, promptTemplate: string): Promise<void> {
  await apiClient.put(`/prompt-templates/${type}`, { prompt_template: promptTemplate });
}
