/** Slug → leadlist_used values mapping (single source of truth). */
export const CAMPAIGN_LEADLIST_MAP: Record<string, string[]> = {
  "segment-a": ["leadlist_6_segment_a", "sourceOneSegmentA", "source_two_leadlist", "source_three_leadlist"],
  "segment-b": ["leadlist_5_segment_b"],
  "mql": ["mql_leadlist", "hubspotMqlWebhook", "leadlist_7_hubspotcrmexports"],
  "segment-c": ["source_four_leadlist"],
  "base": ["leadlist", "leadlist_2", "leadlist_3", "leadlist_4_apify"],
}

/** @deprecated use CAMPAIGN_LEADLIST_MAP */
export const CAMPAIGN_SLUG_TO_LEADLIST: Record<string, string> = {
  "segment-a": "leadlist_6_segment_a",
}

export const LEADLIST_6_SEGMENT_A = "leadlist_6_segment_a"

export interface CampaignSummary {
  leads_count: number
  contacted_count: number
  appointments: number
}

export interface CampaignLead {
  id: string
  contact_name: string | null
  company_name: string | null
  email: string | null
  phone: string | null
  status: string | null
  created_at: string | null
  updated_at: string | null
  last_called_at: string | null
  engagement_score: number | null
  job_title: string | null
}

export interface CallAnalyticsByLeadlist {
  total_calls: number
  total_duration_seconds: number
  total_cost_cents: number
  appointments_booked: number
}

export interface EmailAnalyticsByLeadlist {
  leads_count: number
  email_sent_count: number
  email_opened_count: number
  email_replied_count: number
}

export interface SmsAnalyticsByLeadlist {
  leads_count: number
  messaged_count: number
  replied_count: number
}

/** Daily row for call charts */
export interface CallDailyRow {
  d: string
  calls_count: number
  duration_seconds: number
  cost_cents: number
  appointments: number
}

/** Daily row for email charts */
export interface EmailDailyRow {
  d: string
  leads_count: number
  sent: number
  opened: number
  replied: number
}

/** Daily row for SMS charts */
export interface SmsDailyRow {
  d: string
  messaged: number
  replied: number
}
