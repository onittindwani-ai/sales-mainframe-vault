"use server"

import { supabase } from "@/lib/supabase"
import { getInstantlyOverview, getInstantlyDaily } from "@/lib/instantly"

export interface DashboardMetrics {
  totalLeads: number
  totalAppointments: number
  calls: {
    total: number
    appointments: number
    minutes: number
    costCents: number
  }
  emails: {
    total: number
    appointments: number
  }
  sms: {
    total: number
    appointments: number
  }
  trends: OutreachTrend[]
  hotLeads: HotLead[]
}

export interface OutreachTrend {
  date: string
  calls_sent: number
  emails_sent: number
  sms_sent: number
  appointments_booked: number
}

export interface HotLead {
  id: string
  contact_name: string
  company_name: string
  status: string
  engagement_score: number
}

export async function getDashboardMetrics(
  startDate?: string,
  endDate?: string,
  leadType?: string,
): Promise<DashboardMetrics> {
  const today = new Date()
  const thirtyDaysAgo = new Date(today)
  thirtyDaysAgo.setDate(today.getDate() - 30)

  const finalStartStr = startDate || thirtyDaysAgo.toISOString().split('T')[0]
  const finalEndStr = endDate || today.toISOString().split('T')[0]

  try {
    // 1. Fetch Summary Stats via RPC
    const { data: summary, error: summaryError } = await supabase.rpc('get_dashboard_summary_stats', {
      p_start_date: finalStartStr,
      p_end_date: finalEndStr
    })

    if (summaryError) {
      console.error("[DashboardMetrics] ❌ RPC get_dashboard_summary_stats failed:", JSON.stringify(summaryError, null, 2))
    }

    // 2. Fetch Trends directly from analytics + leads
    const [
      { data: callRows, error: callErr },
      { data: emailRows, error: emailErr },
      { data: smsRows, error: smsErr },
      { data: callsDataRows, error: callsDataErr },
    ] = await Promise.all([
      supabase
        .from("call_analytics")
        .select('created_at_date,calls_sent,appointments_booked,"cost in cents","duration in minutes"')
        .gte("created_at_date", finalStartStr)
        .lte("created_at_date", finalEndStr),
      supabase
        .from("email_analytics")
        .select("created_at_date,emails_sent,email_meetings_booked")
        .gte("created_at_date", finalStartStr)
        .lte("created_at_date", finalEndStr),
      supabase
        .from("sms_analytics")
        .select("created_at_date,messages_sent,appointments_booked")
        .gte("created_at_date", finalStartStr)
        .lte("created_at_date", finalEndStr),
      supabase
        .from("calls_data")
        .select("created_at,call_status,total_duration_seconds,cost_to_show_in_cents")
        .gte("created_at", `${finalStartStr}T00:00:00`)
        .lte("created_at", `${finalEndStr}T23:59:59`),
    ])

    if (callErr) console.error("[DashboardMetrics] ❌ call_analytics query failed:", JSON.stringify(callErr, null, 2))
    if (emailErr) console.error("[DashboardMetrics] ❌ email_analytics query failed:", JSON.stringify(emailErr, null, 2))
    if (smsErr) console.error("[DashboardMetrics] ❌ sms_analytics query failed:", JSON.stringify(smsErr, null, 2))
    if (callsDataErr) console.error("[DashboardMetrics] ❌ calls_data query failed:", JSON.stringify(callsDataErr, null, 2))

    // Aggregate by date for charts (same sources as Analytics: call_analytics, email_analytics, sms_analytics, leads)
    const trendMap = new Map<string, OutreachTrend>()
    let totalCallMinutesFromAnalytics = 0
    let totalCallCostCentsFromAnalytics = 0
    let totalCallAppointmentsFromAnalytics = 0
    let totalEmailAppointmentsFromAnalytics = 0
    let totalSmsAppointmentsFromAnalytics = 0
    let totalCallCostCentsFromData = 0
    let totalCallDurationSecsFromData = 0
    let totalCallAppointmentsFromData = 0

    const ensureEntry = (date: string): OutreachTrend => {
      const key = date || ""
      if (!trendMap.has(key)) {
        trendMap.set(key, {
          date: key,
          calls_sent: 0,
          emails_sent: 0,
          sms_sent: 0,
          appointments_booked: 0,
        })
      }
      // non-null because just set
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      return trendMap.get(key)!
    }

    ;(callRows || []).forEach((row: any) => {
      const d = row.created_at_date
      // calls_sent omitted — call_analytics.calls_sent is NULL for all recent data.
      // calls_data loop below is the authoritative source for calls_sent counts.
      ensureEntry(d)
      totalCallMinutesFromAnalytics += Number(row["duration in minutes"] || 0)
      totalCallCostCentsFromAnalytics += Number(row["cost in cents"] || 0)
    })

    ;(emailRows || []).forEach((row: any) => {
      const d = row.created_at_date
      const e = ensureEntry(d)
      e.emails_sent += Number(row.emails_sent || 0)
      totalEmailAppointmentsFromAnalytics += Number(row.email_meetings_booked || 0)
    })

    ;(smsRows || []).forEach((row: any) => {
      const d = row.created_at_date
      const e = ensureEntry(d)
      e.sms_sent += Number(row.messages_sent || 0)
      totalSmsAppointmentsFromAnalytics += Number(row.appointments_booked || 0)
    })

    // calls_data is the authoritative source: one row per call placed.
    // call_analytics.calls_sent is NULL for all recent data — use calls_data for accurate counts.
    ;(callsDataRows || []).forEach((row: any) => {
      const d = row.created_at ? String(row.created_at).split("T")[0] : ""
      if (!d) return
      const e = ensureEntry(d)
      e.calls_sent += 1
      totalCallCostCentsFromData += Number(row.cost_to_show_in_cents || 0)
      totalCallDurationSecsFromData += Number(row.total_duration_seconds || 0)
      if ((row.call_status || "").toLowerCase().includes("appointment booked")) {
        totalCallAppointmentsFromData += 1
        e.appointments_booked += 1
      }
    })

    // Merge Instantly daily email data into trends (same as Analytics tab – accurate email sent per day)
    try {
      const instantlyDaily = await getInstantlyDaily(finalStartStr, finalEndStr)
      if (Array.isArray(instantlyDaily) && instantlyDaily.length > 0) {
        for (const row of instantlyDaily) {
          const d = row.date ? String(row.date).slice(0, 10) : ""
          if (!d) continue
          const e = ensureEntry(d)
          e.emails_sent = Number(row.sent ?? 0)
        }
      }
    } catch {
      // keep email_analytics-based emails_sent in trends
    }

    // appointments_booked in trends comes solely from call_analytics.appointments_booked (already
    // aggregated above). Using leads.appointment_booked_for_hubspot_tz caused two bugs:
    //   1. Double-counting: call_analytics already captures call appointments
    //   2. Wrong-day assignment: books future-scheduled appointments on the appointment date
    //      (e.g. leads called on one day with meetings days later were counted on the meeting day)
    // The metric boxes use call_analytics as the source of truth — the chart must match.

    // When a specific lead type is requested, overlay filtered trends from mql_get_outreach_analytics_by_type
    if (leadType && leadType !== "all") {
      try {
        const { data: filteredTrends } = await supabase.rpc('mql_get_outreach_analytics_by_type', {
          p_lead_type: leadType
        })
        if (Array.isArray(filteredTrends) && filteredTrends.length > 0) {
          trendMap.clear()
          for (const row of filteredTrends) {
            const d = String(row.date || "").slice(0, 10)
            if (!d) continue
            trendMap.set(d, {
              date: d,
              calls_sent: Number(row.calls_sent || 0),
              emails_sent: Number(row.emails_sent || 0),
              sms_sent: Number(row.sms_sent || 0),
              appointments_booked: 0,
            })
          }
        }
      } catch {
        // keep existing trend data on failure
      }
    }

    const trends: OutreachTrend[] = Array.from(trendMap.values()).sort((a, b) =>
      (a.date || "").localeCompare(b.date || "")
    )

    // 3. Fetch Hot Leads via RPC
    const { data: hotLeads, error: hotLeadsError } = await supabase.rpc('get_hot_leads_analytics', {
      p_limit: 5,
      p_start_date: finalStartStr,
      p_end_date: finalEndStr
    })

    if (hotLeadsError) {
      console.error("[DashboardMetrics] ❌ RPC get_hot_leads_analytics failed:", JSON.stringify(hotLeadsError, null, 2))
    } else {
      console.log(`[DashboardMetrics] ✅ get_hot_leads_analytics loaded successfully. Found ${hotLeads?.length || 0} hot leads.`)
    }

    const s = summary || {}
    // calls_data is the authoritative source for all call metrics (call_analytics has NULL for recent data)
    const callCostCents = totalCallCostCentsFromData > 0
      ? totalCallCostCentsFromData
      : (s.calls?.cost_cents != null ? Number(s.calls.cost_cents) : totalCallCostCentsFromAnalytics)
    const callMinutes = totalCallDurationSecsFromData > 0
      ? totalCallDurationSecsFromData / 60
      : (s.calls?.duration_seconds != null ? Number(s.calls.duration_seconds) / 60 : totalCallMinutesFromAnalytics)

    // Call appointments: prefer calls_data (most granular), then RPC, then call_analytics aggregation
    const callAppointments = totalCallAppointmentsFromData > 0
      ? totalCallAppointmentsFromData
      : ((s.calls?.appointments != null && Number(s.calls.appointments) > 0)
          ? Number(s.calls.appointments)
          : totalCallAppointmentsFromAnalytics)

    // Total calls: prefer calls_data row count (= total calls placed in period)
    const callsTotal = (callsDataRows?.length || 0) > 0
      ? (callsDataRows?.length || 0)
      : Number(s.calls?.total ?? 0)

    // Email: prefer Instantly when configured (same as Analytics tab)
    let emailsTotal = Number(s.emails?.total ?? 0)
    let emailsAppointments = (s.emails?.appointments != null && Number(s.emails.appointments) > 0)
      ? Number(s.emails.appointments)
      : totalEmailAppointmentsFromAnalytics
    try {
      const instantlyOverview = await getInstantlyOverview(finalStartStr, finalEndStr)
      if (instantlyOverview?.emails_sent_count != null && Number(instantlyOverview.emails_sent_count) > 10) {
        emailsTotal = Number(instantlyOverview.emails_sent_count)
        emailsAppointments = Number(instantlyOverview.total_meeting_booked ?? 0)
      }
    } catch {
      // keep email_analytics-based values
    }

    // SMS appointments: prefer RPC, fall back to sms_analytics aggregation
    const smsAppointments = (s.sms?.appointments != null && Number(s.sms.appointments) > 0)
      ? Number(s.sms.appointments)
      : totalSmsAppointmentsFromAnalytics

    // Total appointments: sum across all channels from analytics tables (most reliable; leads.appointment_booked_for may be unpopulated)
    const totalAppointmentsFromAnalytics = callAppointments + emailsAppointments + smsAppointments
    // RPC may return 0 (uses wrong call_status filter); use analytics-based sum as source of truth
    const totalAppointmentsGlobal = (s.total_appointments_global != null && Number(s.total_appointments_global) > 0)
      ? Number(s.total_appointments_global)
      : totalAppointmentsFromAnalytics

    return {
      totalLeads: Number(s.total_leads ?? 0),
      totalAppointments: totalAppointmentsGlobal,
      calls: {
        total: callsTotal,
        appointments: callAppointments,
        minutes: callMinutes,
        costCents: callCostCents,
      },
      emails: { total: emailsTotal, appointments: emailsAppointments },
      sms: { total: Number(s.sms?.total ?? 0), appointments: smsAppointments },
      trends,
      hotLeads: (hotLeads || []).map((l: any) => {
        const contactName = (l.contact_name || "").trim()
        const companyName = (l.company_name || "").trim()

        return {
          id: l.id || "",
          contact_name: contactName || companyName || "Unknown",
          company_name: companyName || contactName || "N/A",
          status: l.status || "new",
          engagement_score: Number(l.engagement_score || 0),
        }
      })
    }
  } catch (error) {
    console.error("Error in getDashboardMetrics:", error)
    return {
      totalLeads: 0,
      totalAppointments: 0,
      calls: { total: 0, appointments: 0, minutes: 0, costCents: 0 },
      emails: { total: 0, appointments: 0 },
      sms: { total: 0, appointments: 0 },
      trends: [],
      hotLeads: []
    }
  }
}