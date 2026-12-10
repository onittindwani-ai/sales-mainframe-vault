"use server"

import { supabase } from "@/lib/supabase"
import { getInstantlyOverview, getInstantlyCampaignAnalytics, getInstantlyDaily } from "@/lib/instantly"

export type DailyCallRow = {
  date: string
  sent: number
  picked_up: number
  voicemails: number
  interested: number
  appointments: number
  cost_cents: number
  duration_mins: number
}
export type DailyEmailRow = {
  date: string
  sent: number
  opened: number
  replied: number
  clicks: number
  appointments: number
}
export type DailySmsRow = {
  date: string
  sent: number
  replied: number
  interested: number
  appointments: number
}

/** Get date string YYYY-MM-DD from row; prefer created_at so daily series matches RPC (which filters by created_at). */
function rowDate(row: any): string {
  if (row.created_at != null) {
    const s = String(row.created_at).split("T")[0]
    if (s && s.length >= 10) return s
  }
  if (row.created_at_date != null) {
    const s = String(row.created_at_date).split("T")[0]
    if (s && s.length >= 10) return s
  }
  return ""
}

function buildCallsDaily(
  callRows: any[],
  callsDataRows: any[]
): DailyCallRow[] {
  const byDate = new Map<
    string,
    { sent: number; picked_up: number; voicemails: number; interested: number; appointments: number; cost_cents: number; duration_seconds: number }
  >()
  // calls_data is the single source of truth: one row per call placed.
  // call_analytics.calls_sent is NULL for all recent data — never use it for sent count.
  ;(callsDataRows || []).forEach((row: any) => {
    const created = row.created_at
    const d = created ? String(created).split("T")[0] : ""
    if (!d) return
    const cur = byDate.get(d) || {
      sent: 0,
      picked_up: 0,
      voicemails: 0,
      interested: 0,
      appointments: 0,
      cost_cents: 0,
      duration_seconds: 0,
    }
    cur.sent += 1
    cur.duration_seconds += Number(row.total_duration_seconds || 0)
    cur.cost_cents += Number(row.cost_to_show_in_cents || 0)
    if ((row.call_status || "").toLowerCase().includes("appointment booked")) {
      cur.appointments += 1
    }
    byDate.set(d, cur)
  })
  // Supplement with call_analytics for picked_up/voicemails/interested only (not sent/cost/duration)
  ;(callRows || []).forEach((row: any) => {
    const d = rowDate(row)
    if (!d) return
    const cur = byDate.get(d)
    if (!cur) return
    cur.picked_up += Number(row.calls_picked_up || 0)
    cur.voicemails += Number(row.voicemails || 0)
    cur.interested += Number(row.interested || 0)
    byDate.set(d, cur)
  })
  return Array.from(byDate.entries())
    .map(([date, v]) => ({
      date,
      sent: v.sent,
      picked_up: v.picked_up,
      voicemails: v.voicemails,
      interested: v.interested,
      appointments: v.appointments,
      cost_cents: v.cost_cents,
      duration_mins: v.duration_seconds / 60,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

function buildEmailsDaily(emailRows: any[]): DailyEmailRow[] {
  const byDate = new Map<string, { sent: number; opened: number; replied: number; clicks: number; appointments: number }>()
  ;(emailRows || []).forEach((row: any) => {
    const d = rowDate(row)
    if (!d) return
    const cur = byDate.get(d) || { sent: 0, opened: 0, replied: 0, clicks: 0, appointments: 0 }
    cur.sent += Number(row.emails_sent || 0)
    cur.opened += Number(row.opened || 0)
    cur.replied += Number(row.replied || 0)
    cur.clicks += Number(row.total_clicks_count || 0)
    cur.appointments += Number(row.email_meetings_booked || 0)
    byDate.set(d, cur)
  })
  return Array.from(byDate.entries())
    .map(([date, v]) => ({
      date,
      sent: v.sent,
      opened: v.opened,
      replied: v.replied,
      clicks: v.clicks,
      appointments: v.appointments,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

function buildSmsDaily(smsRows: any[]): DailySmsRow[] {
  const byDate = new Map<string, { sent: number; replied: number; interested: number; appointments: number }>()
  ;(smsRows || []).forEach((row: any) => {
    const d = rowDate(row)
    if (!d) return
    const cur = byDate.get(d) || { sent: 0, replied: 0, interested: 0, appointments: 0 }
    cur.sent += Number(row.messages_sent || 0)
    cur.replied += Number(row.messages_replied_to || 0)
    cur.interested += Number(row.interested || 0)
    cur.appointments += Number(row.appointments_booked || 0)
    byDate.set(d, cur)
  })
  return Array.from(byDate.entries())
    .map(([date, v]) => ({
      date,
      sent: v.sent,
      replied: v.replied,
      interested: v.interested,
      appointments: v.appointments,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

async function fetchDailySeries(start: string, end: string): Promise<{
  callsDaily: DailyCallRow[]
  emailsDaily: DailyEmailRow[]
  smsDaily: DailySmsRow[]
}> {
  // Use created_at range so daily series matches RPC totals (RPC filters by created_at)
  const startTs = `${start}T00:00:00`
  const endTs = `${end}T23:59:59.999`
  const [
    { data: callRows },
    { data: emailRows },
    { data: smsRows },
    { data: callsDataRows },
  ] = await Promise.all([
    supabase
      .from("call_analytics")
      .select('created_at,created_at_date,calls_sent,calls_picked_up,voicemails,interested,appointments_booked,"cost in cents","duration in minutes"')
      .gte("created_at", startTs)
      .lte("created_at", endTs),
    supabase
      .from("email_analytics")
      .select("created_at,created_at_date,emails_sent,opened,replied,emails_bounced,total_clicks_count,email_meetings_booked")
      .gte("created_at", startTs)
      .lte("created_at", endTs),
    supabase
      .from("sms_analytics")
      .select("created_at,created_at_date,messages_sent,messages_replied_to,interested,appointments_booked")
      .gte("created_at", startTs)
      .lte("created_at", endTs),
    supabase
      .from("calls_data")
      .select("total_duration_seconds,combined_cost_cents,actual_cost_in_cents,cost_to_show_in_cents,call_status,created_at")
      .gte("created_at", startTs)
      .lte("created_at", endTs)
      .limit(20000),
  ])
  return {
    callsDaily: buildCallsDaily(callRows || [], callsDataRows || []),
    emailsDaily: buildEmailsDaily(emailRows || []),
    smsDaily: buildSmsDaily(smsRows || []),
  }
}

export async function getComprehensiveAnalytics(startDate?: string, endDate?: string) {
  const finalStartStr = startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]
  const finalEndStr = endDate || new Date().toISOString().split('T')[0]

  try {
    const { data, error } = await supabase.rpc('get_all_analytics_data', {
      p_start_date: finalStartStr,
      p_end_date: finalEndStr
    })

    if (error) {
      console.error("[Analytics] ❌ RPC get_all_analytics_data failed:", JSON.stringify(error, null, 2))
      return getFallbackAnalytics(finalStartStr, finalEndStr)
    }

    // Start from RPC result
    const enriched: any = { ...(data || {}) }

    // 1) Ensure call cost & duration are 100% accurate using calls_data
    try {
      const { data: callsDataRows, error: callsErr } = await supabase
        .from("calls_data")
        .select("total_duration_seconds,combined_cost_cents,actual_cost_in_cents,cost_to_show_in_cents,call_status,created_at")
        .gte("created_at", `${finalStartStr}T00:00:00`)
        .lte("created_at", `${finalEndStr}T23:59:59`)
        .limit(20000)

      if (callsErr) {
        console.error("[Analytics] ❌ RPC enrichment calls_data failed:", JSON.stringify(callsErr, null, 2))
      } else {
        let totalDurationSeconds = 0
        let totalCostCents = 0
        let totalAppointmentsFromCalls = 0

        ;(callsDataRows || []).forEach((row: any) => {
          totalDurationSeconds += Number(row.total_duration_seconds || 0)
          totalCostCents += Number(row.cost_to_show_in_cents || 0)
          if ((row.call_status || "").toLowerCase().includes("appointment booked")) {
            totalAppointmentsFromCalls += 1
          }
        })

        const durationMins = totalDurationSeconds / 60
        enriched.calls = {
          ...(enriched.calls || {}),
          sent: callsDataRows?.length || 0,
          cost_cents: totalCostCents,
          duration_mins: durationMins,
          appointments: totalAppointmentsFromCalls,
        }
      }
    } catch (e) {
      console.error("[Analytics] ❌ RPC enrichment calls_data exception:", e)
    }

    // 2) Enrich RPC result with city-level performance if not already present
    if (!Array.isArray(enriched.cityRegions)) {
      const { data: leadRows, error: cityErr } = await supabase
        .from("leads")
        .select("city,state,country,status,created_at_date")
        .gte("created_at_date", finalStartStr)
        .lte("created_at_date", finalEndStr)

      if (cityErr) {
        console.error("[Analytics] ❌ cityRegions enrichment failed:", JSON.stringify(cityErr, null, 2))
      } else {
        const cityMap = new Map<
          string,
          { city: string; state: string | null; country: string | null; total_leads: number; appointments: number }
        >()

        ;(leadRows || []).forEach((lead: any) => {
          const rawCity = (lead.city || "").trim()
          const rawState = (lead.state || "").trim()
          const rawCountry = (lead.country || "").trim()
          const status = (lead.status || "").toLowerCase()

          const cityLabel = rawCity || "Unknown"
          const key = [cityLabel, rawState, rawCountry].filter(Boolean).join("|")

          const current =
            cityMap.get(key) || {
              city: cityLabel,
              state: rawState || null,
              country: rawCountry || null,
              total_leads: 0,
              appointments: 0,
            }

          current.total_leads += 1
          if (status === "booked") {
            current.appointments += 1
          }

          cityMap.set(key, current)
        })

        enriched.cityRegions = Array.from(cityMap.values())
      }
    }

    const daily = await fetchDailySeries(finalStartStr, finalEndStr)
    enriched.callsDaily = daily.callsDaily
    enriched.emailsDaily = daily.emailsDaily
    enriched.smsDaily = daily.smsDaily

    // 3) Prefer Instantly for email metrics and daily series (overview, daily, per-campaign for filter)
    const [instantlyOverview, instantlyCampaigns, instantlyDaily] = await Promise.all([
      getInstantlyOverview(finalStartStr, finalEndStr),
      getInstantlyCampaignAnalytics(finalStartStr, finalEndStr),
      getInstantlyDaily(finalStartStr, finalEndStr),
    ])
    if (instantlyOverview && Number(instantlyOverview.emails_sent_count ?? 0) > 10) {
      enriched.emails = {
        sent: instantlyOverview.emails_sent_count ?? 0,
        opened: instantlyOverview.open_count_unique ?? instantlyOverview.open_count ?? 0,
        replied: instantlyOverview.reply_count_unique ?? instantlyOverview.reply_count ?? 0,
        bounced: instantlyOverview.bounced_count ?? 0,
        clicks: instantlyOverview.link_click_count_unique ?? instantlyOverview.link_click_count ?? 0,
        appointments: instantlyOverview.total_meeting_booked ?? 0,
      }
      enriched.instantlyOverview = instantlyOverview
    }
    if (Array.isArray(instantlyCampaigns) && instantlyCampaigns.length > 0) {
      enriched.instantlyCampaigns = instantlyCampaigns
    }
    if (Array.isArray(instantlyDaily) && instantlyDaily.length > 0) {
      enriched.emailsDaily = instantlyDaily
    }

    return enriched
  } catch (error) {
    console.error("[Analytics] 💥 Exception in getComprehensiveAnalytics:", error)
    return getFallbackAnalytics(finalStartStr, finalEndStr)
  }
}

async function getFallbackAnalytics(start: string, end: string) {
  try {
    const [
      { data: callRows, error: callErr },
      { data: emailRows, error: emailErr },
      { data: smsRows, error: smsErr },
      { data: leadRows, error: leadErr },
      { data: callsDataRows, error: callsDataErr },
    ] = await Promise.all([
      supabase
        .from("call_analytics")
        .select('created_at_date,calls_sent,calls_picked_up,voicemails,interested,appointments_booked,"cost in cents","duration in minutes"')
        .gte("created_at_date", start)
        .lte("created_at_date", end),
      supabase
        .from("email_analytics")
        .select("created_at_date,emails_sent,opened,replied,emails_bounced,total_clicks_count,email_meetings_booked")
        .gte("created_at_date", start)
        .lte("created_at_date", end),
      supabase
        .from("sms_analytics")
        .select("created_at_date,messages_sent,messages_replied_to,interested,appointments_booked")
        .gte("created_at_date", start)
        .lte("created_at_date", end),
      supabase
        .from("leads")
        .select("status,city,state,country,created_at_date")
        .gte("created_at_date", start)
        .lte("created_at_date", end),
      supabase
        .from("calls_data")
        .select("retell_agent_id,total_duration_seconds,combined_cost_cents,actual_cost_in_cents,cost_to_show_in_cents,call_status,created_at")
        .gte("created_at", `${start}T00:00:00`)
        .lte("created_at", `${end}T23:59:59`)
        .limit(20000),
    ])

    if (callErr) console.error("[Analytics] ❌ fallback call_analytics failed:", JSON.stringify(callErr, null, 2))
    if (emailErr) console.error("[Analytics] ❌ fallback email_analytics failed:", JSON.stringify(emailErr, null, 2))
    if (smsErr) console.error("[Analytics] ❌ fallback sms_analytics failed:", JSON.stringify(smsErr, null, 2))
    if (leadErr) console.error("[Analytics] ❌ fallback leads query failed:", JSON.stringify(leadErr, null, 2))
    if (callsDataErr) console.error("[Analytics] ❌ fallback calls_data query failed:", JSON.stringify(callsDataErr, null, 2))

    const calls = {
      sent: 0,
      picked_up: 0,
      voicemails: 0,
      interested: 0,
      appointments: 0,
      cost_cents: 0,
      duration_mins: 0,
    }

    ;(callRows || []).forEach((row: any) => {
      calls.sent += Number(row.calls_sent || 0)
      calls.picked_up += Number(row.calls_picked_up || 0)
      calls.voicemails += Number(row.voicemails || 0)
      calls.interested += Number(row.interested || 0)
      // appointments from calls_data only (see below) so chart and total match
      calls.cost_cents += Number(row["cost in cents"] || 0)
      calls.duration_mins += Number(row["duration in minutes"] || 0)
    })

    // Appointments from calls = count of completed calls in calls_data (same source as daily chart)
    let appointmentsFromCallsData = 0
    ;(callsDataRows || []).forEach((row: any) => {
      if ((row.call_status || "").toLowerCase().includes("appointment booked")) {
        appointmentsFromCallsData += 1
      }
    })
    calls.appointments = appointmentsFromCallsData

    const emails = {
      sent: 0,
      opened: 0,
      replied: 0,
      bounced: 0,
      clicks: 0,
      appointments: 0,
    }

    ;(emailRows || []).forEach((row: any) => {
      emails.sent += Number(row.emails_sent || 0)
      emails.opened += Number(row.opened || 0)
      emails.replied += Number(row.replied || 0)
      emails.bounced += Number(row.emails_bounced || 0)
      emails.clicks += Number(row.total_clicks_count || 0)
      emails.appointments += Number(row.email_meetings_booked || 0)
    })

    const sms = {
      sent: 0,
      replied: 0,
      interested: 0,
      appointments: 0,
    }

    ;(smsRows || []).forEach((row: any) => {
      sms.sent += Number(row.messages_sent || 0)
      sms.replied += Number(row.messages_replied_to || 0)
      sms.interested += Number(row.interested || 0)
      sms.appointments += Number(row.appointments_booked || 0)
    })

    // Use leads table for actual SMS reply count (sms_analytics.messages_replied_to is stale at ~31 total)
    try {
      const { count: smsReplyCount } = await supabase
        .from("leads")
        .select("*", { count: "exact", head: true })
        .or('sms_replied_to_or_not.eq.true,cold_sms_replied.eq.true')
      if (typeof smsReplyCount === "number" && smsReplyCount > sms.replied) {
        sms.replied = smsReplyCount
      }
    } catch {
      // keep sms_analytics-based reply count
    }

    const pipelineMap = new Map<string, number>()
    const regionMap = new Map<string, { total_leads: number; appointments: number }>()
    const cityMap = new Map<
      string,
      { city: string; state: string | null; country: string | null; total_leads: number; appointments: number }
    >()

    ;(leadRows || []).forEach((lead: any) => {
      const status: string = lead.status || "unknown"
      pipelineMap.set(status, (pipelineMap.get(status) || 0) + 1)

      const regionKey = lead.state || "Unknown"
      const region = regionMap.get(regionKey) || { total_leads: 0, appointments: 0 }
      region.total_leads += 1
      if (status === "booked") {
        region.appointments += 1
      }
      regionMap.set(regionKey, region)

      const rawCity = (lead.city || "").trim()
      const rawState = (lead.state || "").trim()
      const rawCountry = (lead.country || "").trim()
      const cityLabel = rawCity || "Unknown"
      const cityKey = [cityLabel, rawState, rawCountry].filter(Boolean).join("|")
      const cityEntry =
        cityMap.get(cityKey) || {
          city: cityLabel,
          state: rawState || null,
          country: rawCountry || null,
          total_leads: 0,
          appointments: 0,
        }
      cityEntry.total_leads += 1
      if (status.toLowerCase() === "booked") {
        cityEntry.appointments += 1
      }
      cityMap.set(cityKey, cityEntry)
    })

    const pipeline = Array.from(pipelineMap.entries()).map(([stage, count]) => ({
      stage,
      count,
    }))

    const regions = Array.from(regionMap.entries()).map(([region, value]) => ({
      region,
      total_leads: value.total_leads,
      appointments: value.appointments,
    }))

    // Derive authoritative totals from calls_data
    let totalDurationSeconds = 0
    let totalCostCents = 0

    const agentsMap = new Map<
      string,
      { total_calls: number; total_duration_seconds: number; total_cost_cents: number; appointments_booked: number }
    >()

    ;(callsDataRows || []).forEach((row: any) => {
      const agentId = row.retell_agent_id || "default"

      const cost = Number(row.cost_to_show_in_cents || 0)

      const durationSeconds = Number(row.total_duration_seconds || 0)

      totalDurationSeconds += durationSeconds
      totalCostCents += cost

      const current =
        agentsMap.get(agentId) || {
          total_calls: 0,
          total_duration_seconds: 0,
          total_cost_cents: 0,
          appointments_booked: 0,
        }
      current.total_calls += 1
      current.total_duration_seconds += durationSeconds
      current.total_cost_cents += cost
      if ((row.call_status || "").toLowerCase().includes("appointment booked")) {
        current.appointments_booked += 1
      }
      agentsMap.set(agentId, current)
    })

    const agents = Array.from(agentsMap.entries()).map(([agent_id, stats]) => ({
      agent_id,
      ...stats,
    }))

    const callsDaily = buildCallsDaily(callRows || [], callsDataRows || [])
    let emailsDaily = buildEmailsDaily(emailRows || [])
    const smsDaily = buildSmsDaily(smsRows || [])

    // Prefer Instantly for email metrics and daily series when available
    const [instantlyOverview, instantlyCampaigns, instantlyDaily] = await Promise.all([
      getInstantlyOverview(start, end),
      getInstantlyCampaignAnalytics(start, end),
      getInstantlyDaily(start, end),
    ])
    let finalEmails = emails
    if (instantlyOverview && Number(instantlyOverview.emails_sent_count ?? 0) > 10) {
      finalEmails = {
        sent: instantlyOverview.emails_sent_count ?? 0,
        opened: instantlyOverview.open_count_unique ?? instantlyOverview.open_count ?? 0,
        replied: instantlyOverview.reply_count_unique ?? instantlyOverview.reply_count ?? 0,
        bounced: instantlyOverview.bounced_count ?? 0,
        clicks: instantlyOverview.link_click_count_unique ?? instantlyOverview.link_click_count ?? 0,
        appointments: instantlyOverview.total_meeting_booked ?? 0,
      }
    }
    if (Array.isArray(instantlyDaily) && instantlyDaily.length > 0) {
      emailsDaily = instantlyDaily
    }

    const result: any = {
      calls: {
        ...calls,
        sent: callsDataRows?.length || 0,
        cost_cents: totalCostCents,
        duration_mins: totalDurationSeconds / 60,
      },
      emails: finalEmails,
      sms,
      pipeline,
      regions,
      cityRegions: Array.from(cityMap.values()),
      agents,
      callsDaily,
      emailsDaily,
      smsDaily,
    }
    if (instantlyOverview) result.instantlyOverview = instantlyOverview
    if (Array.isArray(instantlyCampaigns) && instantlyCampaigns.length > 0) result.instantlyCampaigns = instantlyCampaigns
    return result
  } catch (error) {
    console.error("[Analytics] 💥 Exception in getFallbackAnalytics:", error)
    // Last-resort empty structure
    return {
      calls: { sent: 0, picked_up: 0, voicemails: 0, interested: 0, appointments: 0, cost_cents: 0, duration_mins: 0 },
      emails: { sent: 0, opened: 0, replied: 0, bounced: 0, clicks: 0, appointments: 0 },
      sms: { sent: 0, replied: 0, interested: 0, appointments: 0 },
      pipeline: [],
      regions: [],
      agents: [],
      callsDaily: [],
      emailsDaily: [],
      smsDaily: [],
    }
  }
}
