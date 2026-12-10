"use server"

import { supabase } from "@/lib/supabase"
import type {
  CampaignSummary,
  CampaignLead,
  CallAnalyticsByLeadlist,
  EmailAnalyticsByLeadlist,
  SmsAnalyticsByLeadlist,
  CallDailyRow,
  EmailDailyRow,
  SmsDailyRow,
} from "@/lib/campaigns-config"

export async function getCampaignSummaryByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<CampaignSummary> {
  try {
    const { data, error } = await supabase.rpc("get_campaign_summary_by_leadlist", {
      p_leadlist: p_leadlist || null,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (error) {
      console.error("[Campaigns] get_campaign_summary_by_leadlist error:", error)
      return { leads_count: 0, contacted_count: 0, appointments: 0 }
    }
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return {
        leads_count: Number((data as CampaignSummary).leads_count) ?? 0,
        contacted_count: Number((data as CampaignSummary).contacted_count) ?? 0,
        appointments: Number((data as CampaignSummary).appointments) ?? 0,
      }
    }
    if (Array.isArray(data) && data.length > 0) {
      const row = data[0] as CampaignSummary
      return {
        leads_count: Number(row.leads_count) ?? 0,
        contacted_count: Number(row.contacted_count) ?? 0,
        appointments: Number(row.appointments) ?? 0,
      }
    }
    return { leads_count: 0, contacted_count: 0, appointments: 0 }
  } catch (e) {
    console.error("[Campaigns] getCampaignSummaryByLeadlist exception:", e)
    return { leads_count: 0, contacted_count: 0, appointments: 0 }
  }
}

export async function getLeadsByLeadlist(
  p_leadlist: string,
  p_limit: number,
  p_offset: number,
  p_start_date?: string | null,
  p_end_date?: string | null,
  p_status?: string | null
): Promise<CampaignLead[]> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return []

  try {
    const { data, error } = await supabase.rpc("get_leads_by_leadlist", {
      p_leadlist: leadlist,
      p_limit,
      p_offset,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
      p_status: (p_status && p_status.trim() && p_status !== "all" ? p_status.trim() : null) as string | null,
    })
    if (!error && Array.isArray(data) && data.length >= 0) {
      return data as CampaignLead[]
    }
    if (error) {
      console.warn("[Campaigns] get_leads_by_leadlist RPC error, using fallback:", error.message || error)
    }
    // Fallback: fetch directly from leads when RPC fails or returns unexpected shape
    let query = supabase
      .from("leads")
      .select("id, contact_name, company_name, email, phone, status, created_at, updated_at, last_called_at, job_title, email_opened, email_replied_to, sms_replied_to_or_not, called_or_not")
      .eq("leadlist_used", leadlist)
      .order("updated_at", { ascending: false })
      .range(p_offset, p_offset + p_limit - 1)
    if (p_start_date) query = query.gte("created_at_date", p_start_date)
    if (p_end_date) query = query.lte("created_at_date", p_end_date)
    const { data: rows, error: fallbackError } = await query
    if (fallbackError) {
      console.error("[Campaigns] getLeadsByLeadlist fallback error:", fallbackError)
      return []
    }
    return (rows || []).map((r: Record<string, unknown>) => {
      const engagement =
        (r.email_opened ? 1 : 0) +
        (r.email_replied_to ? 2 : 0) +
        (r.sms_replied_to_or_not ? 2 : 0) +
        (r.called_or_not === true ? 1 : 0)
      return {
        id: r.id,
        contact_name: r.contact_name ?? null,
        company_name: r.company_name ?? null,
        email: r.email ?? null,
        phone: r.phone ?? null,
        status: r.status ?? null,
        created_at: r.created_at ?? null,
        updated_at: r.updated_at ?? null,
        last_called_at: r.last_called_at ?? null,
        engagement_score: engagement,
        job_title: r.job_title ?? null,
      } as CampaignLead
    })
  } catch (e) {
    console.error("[Campaigns] getLeadsByLeadlist exception:", e)
    return []
  }
}

export async function getLeadsCountByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null,
  p_status?: string | null
): Promise<number> {
  try {
    const { data, error } = await supabase.rpc("get_leads_count_by_leadlist", {
      p_leadlist: p_leadlist || null,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
      p_status: (p_status && p_status.trim() && p_status !== "all" ? p_status.trim() : null) as string | null,
    })
    if (error) {
      console.error("[Campaigns] get_leads_count_by_leadlist error:", error)
      return 0
    }
    if (data !== null && typeof data === "number") return data
    if (Array.isArray(data) && data.length > 0) {
      const v = data[0]
      return typeof v === "number" ? v : Number(v) || 0
    }
    return 0
  } catch (e) {
    console.error("[Campaigns] getLeadsCountByLeadlist exception:", e)
    return 0
  }
}

async function getLeadIdsForLeadlist(leadlist: string, limit = 5000): Promise<string[]> {
  const { data } = await supabase.from("leads").select("id").eq("leadlist_used", leadlist).limit(limit)
  return (data || []).map((r: { id: string }) => r.id)
}

function parseDateRange(
  p_start_date?: string | null,
  p_end_date?: string | null
): { start: string; end: string } {
  const end = p_end_date || new Date().toISOString().slice(0, 10)
  const start = p_start_date || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  return { start, end }
}

export async function getCallAnalyticsByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<CallAnalyticsByLeadlist> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return { total_calls: 0, total_duration_seconds: 0, total_cost_cents: 0, appointments_booked: 0 }

  try {
    const { data, error } = await supabase.rpc("get_call_analytics_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data && typeof data === "object" && !Array.isArray(data)) {
      const r = data as CallAnalyticsByLeadlist
      return {
        total_calls: Number(r.total_calls) ?? 0,
        total_duration_seconds: Number(r.total_duration_seconds) ?? 0,
        total_cost_cents: Number(r.total_cost_cents) ?? 0,
        appointments_booked: Number(r.appointments_booked) ?? 0,
      }
    }
    if (!error && Array.isArray(data) && data.length > 0) {
      const r = data[0] as CallAnalyticsByLeadlist
      return {
        total_calls: Number(r.total_calls) ?? 0,
        total_duration_seconds: Number(r.total_duration_seconds) ?? 0,
        total_cost_cents: Number(r.total_cost_cents) ?? 0,
        appointments_booked: Number(r.appointments_booked) ?? 0,
      }
    }
    if (error) console.warn("[Campaigns] get_call_analytics_by_leadlist RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getCallAnalyticsByLeadlist exception, using fallback:", e)
  }

  const { start, end } = parseDateRange(p_start_date, p_end_date)
  const startTs = `${start}T00:00:00.000Z`
  const endTs = `${end}T23:59:59.999Z`
  const leadIds = await getLeadIdsForLeadlist(leadlist)
  if (leadIds.length === 0) return { total_calls: 0, total_duration_seconds: 0, total_cost_cents: 0, appointments_booked: 0 }

  const { data: calls, error: callErr } = await supabase
    .from("calls_data")
    .select("lead_id, total_duration_seconds, cost_to_show_in_cents, actual_cost_in_cents, combined_cost_cents")
    .in("lead_id", leadIds)
    .gte("created_at", startTs)
    .lte("created_at", endTs)
  if (callErr) {
    console.error("[Campaigns] call analytics fallback error:", callErr)
    return { total_calls: 0, total_duration_seconds: 0, total_cost_cents: 0, appointments_booked: 0 }
  }
  const rows = calls || []
  const uniqueLeadIds = [...new Set((rows as { lead_id?: string }[]).map((r) => r.lead_id).filter(Boolean))] as string[]
  let appointments_booked = 0
  if (uniqueLeadIds.length > 0) {
    const { data: leadsWithBooking } = await supabase
      .from("leads")
      .select("id, appointment_booked_for, appointment_booked_for_hubspot_tz, status")
      .in("id", uniqueLeadIds)
    const list = leadsWithBooking || []
    for (const l of list) {
      const hasDate = l.appointment_booked_for != null || l.appointment_booked_for_hubspot_tz != null
      const statusNorm = String(l.status ?? "").toLowerCase().replace(/\s/g, "").replace(/_/g, "")
      const booked = statusNorm.includes("booked") && !statusNorm.includes("rejected")
      if (hasDate || booked) appointments_booked += 1
    }
  }
  let total_duration_seconds = 0
  let total_cost_cents = 0
  for (const r of rows) {
    total_duration_seconds += Number(r.total_duration_seconds) || 0
    const cost = Number(r.cost_to_show_in_cents ?? r.actual_cost_in_cents ?? r.combined_cost_cents) || 0
    total_cost_cents += cost
  }
  return {
    total_calls: rows.length,
    total_duration_seconds,
    total_cost_cents,
    appointments_booked,
  }
}

export async function getEmailAnalyticsByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<EmailAnalyticsByLeadlist> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return { leads_count: 0, email_sent_count: 0, email_opened_count: 0, email_replied_count: 0 }

  try {
    const { data, error } = await supabase.rpc("get_email_analytics_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data && typeof data === "object" && !Array.isArray(data)) {
      const r = data as EmailAnalyticsByLeadlist
      return {
        leads_count: Number(r.leads_count) ?? 0,
        email_sent_count: Number(r.email_sent_count) ?? 0,
        email_opened_count: Number(r.email_opened_count) ?? 0,
        email_replied_count: Number(r.email_replied_count) ?? 0,
      }
    }
    if (!error && Array.isArray(data) && data.length > 0) {
      const r = data[0] as EmailAnalyticsByLeadlist
      return {
        leads_count: Number(r.leads_count) ?? 0,
        email_sent_count: Number(r.email_sent_count) ?? 0,
        email_opened_count: Number(r.email_opened_count) ?? 0,
        email_replied_count: Number(r.email_replied_count) ?? 0,
      }
    }
    if (error) console.warn("[Campaigns] get_email_analytics_by_leadlist RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getEmailAnalyticsByLeadlist exception, using fallback:", e)
  }

  let query = supabase.from("leads").select("id, email_sent, email_opened, email_replied_to").eq("leadlist_used", leadlist)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  const { data: rows, error: qErr } = await query
  if (qErr) {
    console.error("[Campaigns] email analytics fallback error:", qErr)
    return { leads_count: 0, email_sent_count: 0, email_opened_count: 0, email_replied_count: 0 }
  }
  const list = rows || []
  let email_sent_count = 0
  let email_opened_count = 0
  let email_replied_count = 0
  for (const r of list) {
    if (r.email_sent === true) email_sent_count++
    if (r.email_opened === true) email_opened_count++
    if (r.email_replied_to === true) email_replied_count++
  }
  return { leads_count: list.length, email_sent_count, email_opened_count, email_replied_count }
}

export async function getSmsAnalyticsByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<SmsAnalyticsByLeadlist> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return { leads_count: 0, messaged_count: 0, replied_count: 0 }

  try {
    const { data, error } = await supabase.rpc("get_sms_analytics_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data && typeof data === "object" && !Array.isArray(data)) {
      const r = data as SmsAnalyticsByLeadlist
      return {
        leads_count: Number(r.leads_count) ?? 0,
        messaged_count: Number(r.messaged_count) ?? 0,
        replied_count: Number(r.replied_count) ?? 0,
      }
    }
    if (!error && Array.isArray(data) && data.length > 0) {
      const r = data[0] as SmsAnalyticsByLeadlist
      return {
        leads_count: Number(r.leads_count) ?? 0,
        messaged_count: Number(r.messaged_count) ?? 0,
        replied_count: Number(r.replied_count) ?? 0,
      }
    }
    if (error) console.warn("[Campaigns] get_sms_analytics_by_leadlist RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getSmsAnalyticsByLeadlist exception, using fallback:", e)
  }

  let query = supabase
    .from("leads")
    .select("id, messaged_or_not, sms_messages_sent, sms_replied_to_or_not")
    .eq("leadlist_used", leadlist)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  const { data: rows, error: qErr } = await query
  if (qErr) {
    console.error("[Campaigns] sms analytics fallback error:", qErr)
    return { leads_count: 0, messaged_count: 0, replied_count: 0 }
  }
  const list = rows || []
  let messaged_count = 0
  let replied_count = 0
  for (const r of list) {
    if (r.messaged_or_not === true || (Number(r.sms_messages_sent) || 0) > 0) messaged_count++
    if (r.sms_replied_to_or_not === true) replied_count++
  }
  return { leads_count: list.length, messaged_count, replied_count }
}

export async function getCallAnalyticsDailyByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<CallDailyRow[]> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return []

  try {
    const { data, error } = await supabase.rpc("get_call_analytics_daily_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data != null) {
      const arr = Array.isArray(data) ? data : (typeof data === "object" && (data as { d?: unknown }).d !== undefined ? [data] : [])
      if (arr.length > 0) {
        return arr.map((r: Record<string, unknown>) => ({
          d: String(r.d ?? ""),
          calls_count: Number(r.calls_count) ?? 0,
          duration_seconds: Number(r.duration_seconds) ?? 0,
          cost_cents: Number(r.cost_cents) ?? 0,
          appointments: Number(r.appointments) ?? 0,
        })) as CallDailyRow[]
      }
    }
    if (error) console.warn("[Campaigns] get_call_analytics_daily RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getCallAnalyticsDailyByLeadlist exception, using fallback:", e)
  }

  const { start, end } = parseDateRange(p_start_date, p_end_date)
  const startTs = `${start}T00:00:00.000Z`
  const endTs = `${end}T23:59:59.999Z`
  const leadIds = await getLeadIdsForLeadlist(leadlist)
  if (leadIds.length === 0) return []

  const { data: calls, error: callErr } = await supabase
    .from("calls_data")
    .select("created_at, total_duration_seconds, cost_to_show_in_cents, actual_cost_in_cents, combined_cost_cents, call_status")
    .in("lead_id", leadIds)
    .gte("created_at", startTs)
    .lte("created_at", endTs)
    .limit(10000)
  if (callErr || !calls?.length) return []

  const byDate: Record<string, { calls_count: number; duration_seconds: number; cost_cents: number; appointments: number }> = {}
  for (const r of calls) {
    const d = (r.created_at || "").slice(0, 10)
    if (!byDate[d]) byDate[d] = { calls_count: 0, duration_seconds: 0, cost_cents: 0, appointments: 0 }
    byDate[d].calls_count += 1
    byDate[d].duration_seconds += Number(r.total_duration_seconds) || 0
    byDate[d].cost_cents += Number(r.cost_to_show_in_cents ?? r.actual_cost_in_cents ?? r.combined_cost_cents) || 0
    const cs = String(r.call_status || "").toLowerCase().trim()
    if (
      cs === "completed" ||
      cs === "booked" ||
      cs === "appointment booked" ||
      cs.includes("completed") ||
      (cs.includes("booked") && !cs.includes("rejected"))
    )
      byDate[d].appointments += 1
  }
  return Object.entries(byDate)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, v]) => ({ d, ...v })) as CallDailyRow[]
}

export async function getEmailAnalyticsDailyByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<EmailDailyRow[]> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return []

  try {
    const { data, error } = await supabase.rpc("get_email_analytics_daily_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data != null && Array.isArray(data) && data.length > 0) {
      return data.map((r: Record<string, unknown>) => ({
        d: String(r.d ?? ""),
        leads_count: Number(r.leads_count) ?? 0,
        sent: Number(r.sent) ?? 0,
        opened: Number(r.opened) ?? 0,
        replied: Number(r.replied) ?? 0,
      })) as EmailDailyRow[]
    }
    if (error) console.warn("[Campaigns] get_email_analytics_daily RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getEmailAnalyticsDailyByLeadlist exception, using fallback:", e)
  }

  let query = supabase
    .from("leads")
    .select("created_at_date, created_at, email_sent, email_opened, email_replied_to")
    .eq("leadlist_used", leadlist)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  const { data: rows, error: qErr } = await query.limit(10000)
  if (qErr || !rows?.length) return []

  const byDate: Record<string, { leads_count: number; sent: number; opened: number; replied: number }> = {}
  for (const r of rows) {
    const d = (r.created_at_date || (r.created_at || "").slice(0, 10)) || ""
    if (!d) continue
    if (!byDate[d]) byDate[d] = { leads_count: 0, sent: 0, opened: 0, replied: 0 }
    byDate[d].leads_count += 1
    if (r.email_sent === true) byDate[d].sent += 1
    if (r.email_opened === true) byDate[d].opened += 1
    if (r.email_replied_to === true) byDate[d].replied += 1
  }
  return Object.entries(byDate)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, v]) => ({ d, ...v })) as EmailDailyRow[]
}

export async function getSmsAnalyticsDailyByLeadlist(
  p_leadlist: string,
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<SmsDailyRow[]> {
  const leadlist = (p_leadlist || "").trim()
  if (!leadlist) return []

  try {
    const { data, error } = await supabase.rpc("get_sms_analytics_daily_by_leadlist", {
      p_leadlist: leadlist,
      p_start_date: p_start_date || null,
      p_end_date: p_end_date || null,
    })
    if (!error && data != null && Array.isArray(data) && data.length > 0) {
      return data.map((r: Record<string, unknown>) => ({
        d: String(r.d ?? ""),
        messaged: Number(r.messaged) ?? 0,
        replied: Number(r.replied) ?? 0,
      })) as SmsDailyRow[]
    }
    if (error) console.warn("[Campaigns] get_sms_analytics_daily RPC error, using fallback:", error.message)
  } catch (e) {
    console.warn("[Campaigns] getSmsAnalyticsDailyByLeadlist exception, using fallback:", e)
  }

  let query = supabase
    .from("leads")
    .select("created_at_date, created_at, messaged_or_not, sms_messages_sent, sms_replied_to_or_not")
    .eq("leadlist_used", leadlist)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  const { data: rows, error: qErr } = await query.limit(10000)
  if (qErr || !rows?.length) return []

  const byDate: Record<string, { messaged: number; replied: number }> = {}
  for (const r of rows) {
    const d = (r.created_at_date || (r.created_at || "").slice(0, 10)) || ""
    if (!d) continue
    if (!byDate[d]) byDate[d] = { messaged: 0, replied: 0 }
    if (r.messaged_or_not === true || (Number(r.sms_messages_sent) || 0) > 0) byDate[d].messaged += 1
    if (r.sms_replied_to_or_not === true) byDate[d].replied += 1
  }
  return Object.entries(byDate)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, v]) => ({ d, ...v })) as SmsDailyRow[]
}

// ─── Multi-leadlist aggregation helpers ───────────────────────────────────────

export async function getLeadsByLeadlists(
  leadlists: string[],
  p_limit: number,
  p_offset: number,
  p_start_date?: string | null,
  p_end_date?: string | null,
  p_status?: string | null
): Promise<CampaignLead[]> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return []

  let query = supabase
    .from("leads")
    .select("id, contact_name, company_name, email, phone, status, created_at, updated_at, last_called_at, job_title, email_opened, email_replied_to, sms_replied_to_or_not, called_or_not")
    .in("leadlist_used", valid)
    .order("updated_at", { ascending: false })
    .range(p_offset, p_offset + p_limit - 1)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  if (p_status && p_status !== "all") query = query.eq("status", p_status)

  const { data: rows, error } = await query
  if (error) {
    console.error("[Campaigns] getLeadsByLeadlists error:", error)
    return []
  }
  return (rows || []).map((r: Record<string, unknown>) => {
    const engagement =
      (r.email_opened ? 1 : 0) +
      (r.email_replied_to ? 2 : 0) +
      (r.sms_replied_to_or_not ? 2 : 0) +
      (r.called_or_not === true ? 1 : 0)
    return {
      id: r.id,
      contact_name: r.contact_name ?? null,
      company_name: r.company_name ?? null,
      email: r.email ?? null,
      phone: r.phone ?? null,
      status: r.status ?? null,
      created_at: r.created_at ?? null,
      updated_at: r.updated_at ?? null,
      last_called_at: r.last_called_at ?? null,
      engagement_score: engagement,
      job_title: r.job_title ?? null,
    } as CampaignLead
  })
}

export async function getLeadsCountByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null,
  p_status?: string | null
): Promise<number> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return 0

  let query = supabase
    .from("leads")
    .select("id", { count: "exact", head: true })
    .in("leadlist_used", valid)
  if (p_start_date) query = query.gte("created_at_date", p_start_date)
  if (p_end_date) query = query.lte("created_at_date", p_end_date)
  if (p_status && p_status !== "all") query = query.eq("status", p_status)

  const { count, error } = await query
  if (error) {
    console.error("[Campaigns] getLeadsCountByLeadlists error:", error)
    return 0
  }
  return count ?? 0
}

export async function getCallAnalyticsByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<CallAnalyticsByLeadlist> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return { total_calls: 0, total_duration_seconds: 0, total_cost_cents: 0, appointments_booked: 0 }
  const results = await Promise.all(valid.map(l => getCallAnalyticsByLeadlist(l, p_start_date, p_end_date)))
  return results.reduce(
    (acc, r) => ({
      total_calls: acc.total_calls + r.total_calls,
      total_duration_seconds: acc.total_duration_seconds + r.total_duration_seconds,
      total_cost_cents: acc.total_cost_cents + r.total_cost_cents,
      appointments_booked: acc.appointments_booked + r.appointments_booked,
    }),
    { total_calls: 0, total_duration_seconds: 0, total_cost_cents: 0, appointments_booked: 0 }
  )
}

export async function getEmailAnalyticsByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<EmailAnalyticsByLeadlist> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return { leads_count: 0, email_sent_count: 0, email_opened_count: 0, email_replied_count: 0 }
  const results = await Promise.all(valid.map(l => getEmailAnalyticsByLeadlist(l, p_start_date, p_end_date)))
  return results.reduce(
    (acc, r) => ({
      leads_count: acc.leads_count + r.leads_count,
      email_sent_count: acc.email_sent_count + r.email_sent_count,
      email_opened_count: acc.email_opened_count + r.email_opened_count,
      email_replied_count: acc.email_replied_count + r.email_replied_count,
    }),
    { leads_count: 0, email_sent_count: 0, email_opened_count: 0, email_replied_count: 0 }
  )
}

export async function getSmsAnalyticsByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<SmsAnalyticsByLeadlist> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return { leads_count: 0, messaged_count: 0, replied_count: 0 }
  const results = await Promise.all(valid.map(l => getSmsAnalyticsByLeadlist(l, p_start_date, p_end_date)))
  return results.reduce(
    (acc, r) => ({
      leads_count: acc.leads_count + r.leads_count,
      messaged_count: acc.messaged_count + r.messaged_count,
      replied_count: acc.replied_count + r.replied_count,
    }),
    { leads_count: 0, messaged_count: 0, replied_count: 0 }
  )
}

function mergeDailyRows<T extends { d: string }>(
  arrays: T[][],
  merge: (a: T, b: T) => T
): T[] {
  const map = new Map<string, T>()
  for (const arr of arrays) {
    for (const row of arr) {
      const existing = map.get(row.d)
      map.set(row.d, existing ? merge(existing, row) : row)
    }
  }
  return [...map.values()].sort((a, b) => a.d.localeCompare(b.d))
}

export async function getCallAnalyticsDailyByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<CallDailyRow[]> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return []
  const arrays = await Promise.all(valid.map(l => getCallAnalyticsDailyByLeadlist(l, p_start_date, p_end_date)))
  return mergeDailyRows(arrays, (a, b) => ({
    d: a.d,
    calls_count: a.calls_count + b.calls_count,
    duration_seconds: a.duration_seconds + b.duration_seconds,
    cost_cents: a.cost_cents + b.cost_cents,
    appointments: a.appointments + b.appointments,
  }))
}

export async function getEmailAnalyticsDailyByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<EmailDailyRow[]> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return []
  const arrays = await Promise.all(valid.map(l => getEmailAnalyticsDailyByLeadlist(l, p_start_date, p_end_date)))
  return mergeDailyRows(arrays, (a, b) => ({
    d: a.d,
    leads_count: a.leads_count + b.leads_count,
    sent: a.sent + b.sent,
    opened: a.opened + b.opened,
    replied: a.replied + b.replied,
  }))
}

export async function getSmsAnalyticsDailyByLeadlists(
  leadlists: string[],
  p_start_date?: string | null,
  p_end_date?: string | null
): Promise<SmsDailyRow[]> {
  const valid = leadlists.filter(Boolean)
  if (!valid.length) return []
  const arrays = await Promise.all(valid.map(l => getSmsAnalyticsDailyByLeadlist(l, p_start_date, p_end_date)))
  return mergeDailyRows(arrays, (a, b) => ({
    d: a.d,
    messaged: a.messaged + b.messaged,
    replied: a.replied + b.replied,
  }))
}
