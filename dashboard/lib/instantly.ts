/**
 * Instantly API client (server-only). Used for email campaign analytics.
 * Requires INSTANTLY_API_KEY in env.
 */

import { INSTANTLY_ANALYTICS_CAMPAIGN_IDS } from "./instantly-config"

const BASE_URL = "https://api.instantly.ai/api/v2"

export type InstantlyOverview = {
  emails_sent_count: number
  open_count: number
  open_count_unique: number
  link_click_count: number
  link_click_count_unique: number
  reply_count: number
  reply_count_unique: number
  reply_count_automatic: number
  bounced_count: number
  unsubscribed_count: number
  completed_count: number
  contacted_count: number
  new_leads_contacted_count: number
  total_opportunities: number
  total_opportunity_value: number
  total_interested: number
  total_meeting_booked: number
  total_meeting_completed: number
  total_closed: number
}

export type InstantlyCampaignAnalyticsItem = {
  campaign_id: string
  campaign_name: string
  campaign_status: number
  leads_count: number
  contacted_count: number
  emails_sent_count: number
  open_count: number
  open_count_unique: number
  reply_count: number
  reply_count_unique: number
  link_click_count: number
  bounced_count: number
  unsubscribed_count: number
  completed_count: number
  total_opportunities: number
  total_opportunity_value: number
}

function getApiKey(): string | null {
  return process.env.INSTANTLY_API_KEY?.trim() || null
}

function buildParams(ids: string[], startDate?: string, endDate?: string): string {
  const params = new URLSearchParams()
  ids.forEach((id) => params.append("ids", id))
  if (startDate) params.set("start_date", startDate)
  if (endDate) params.set("end_date", endDate)
  return params.toString()
}

/**
 * Fetch analytics overview for configured campaigns (combined).
 * Returns null if API key is missing or request fails.
 */
export async function getInstantlyOverview(
  startDate?: string,
  endDate?: string
): Promise<InstantlyOverview | null> {
  const apiKey = getApiKey()
  if (!apiKey) return null

  const ids = [...INSTANTLY_ANALYTICS_CAMPAIGN_IDS]
  if (ids.length === 0) return null

  const query = buildParams(ids, startDate, endDate)
  const url = `${BASE_URL}/campaigns/analytics/overview?${query}`

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      next: { revalidate: 60 },
    })

    if (!res.ok) {
      console.error("[Instantly] overview failed:", res.status, await res.text())
      return null
    }

    const data = (await res.json()) as InstantlyOverview
    return data
  } catch (e) {
    console.error("[Instantly] overview error:", e)
    return null
  }
}

export type InstantlyDailyRow = {
  date: string
  sent: number
  opened: number
  replied: number
  clicks: number
  appointments: number
}

function parseInstantlyDailyResponse(
  data: Array<{
    date?: string
    sent?: number
    opened?: number
    unique_opened?: number
    replies?: number
    unique_replies?: number
    clicks?: number
    unique_clicks?: number
    opportunities?: number
    unique_opportunities?: number
  }>
): InstantlyDailyRow[] {
  if (!Array.isArray(data)) return []
  const byDate = new Map<string, InstantlyDailyRow>()
  for (const d of data) {
    if (!d?.date) continue
    const date = String(d.date)
    const cur = byDate.get(date) || { date, sent: 0, opened: 0, replied: 0, clicks: 0, appointments: 0 }
    cur.sent += Number(d.sent ?? 0)
    cur.opened += Number(d.unique_opened ?? d.opened ?? 0)
    cur.replied += Number(d.unique_replies ?? d.replies ?? 0)
    cur.clicks += Number(d.unique_clicks ?? d.clicks ?? 0)
    cur.appointments += Number(d.opportunities ?? d.unique_opportunities ?? 0)
    byDate.set(date, cur)
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Fetch daily campaign analytics (for "emails sent over time", "opens over time", etc.).
 * Tries all campaigns first; if empty, fetches per campaign and merges.
 * Returns null if API key is missing or request fails.
 */
export async function getInstantlyDaily(
  startDate?: string,
  endDate?: string
): Promise<InstantlyDailyRow[] | null> {
  const apiKey = getApiKey()
  if (!apiKey) return null

  const params = new URLSearchParams()
  if (startDate) params.set("start_date", startDate)
  if (endDate) params.set("end_date", endDate)
  const query = params.toString()
  const baseUrl = `${BASE_URL}/campaigns/analytics/daily`

  const fetchDaily = async (campaignId?: string): Promise<InstantlyDailyRow[]> => {
    const q = campaignId ? `${query ? query + "&" : ""}campaign_id=${encodeURIComponent(campaignId)}` : query
    const url = q ? `${baseUrl}?${q}` : baseUrl
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      next: { revalidate: 60 },
    })
    if (!res.ok) return []
    const data = (await res.json()) as unknown
    return parseInstantlyDailyResponse(Array.isArray(data) ? data : [])
  }

  try {
    let rows = await fetchDaily()
    if (rows.length === 0 && INSTANTLY_ANALYTICS_CAMPAIGN_IDS.length > 0) {
      const perCampaign = await Promise.all(
        INSTANTLY_ANALYTICS_CAMPAIGN_IDS.map((id) => fetchDaily(id))
      )
      const byDate = new Map<string, InstantlyDailyRow>()
      for (const list of perCampaign) {
        for (const row of list) {
          const cur = byDate.get(row.date) || { date: row.date, sent: 0, opened: 0, replied: 0, clicks: 0, appointments: 0 }
          cur.sent += row.sent
          cur.opened += row.opened
          cur.replied += row.replied
          cur.clicks += row.clicks
          cur.appointments += row.appointments
          byDate.set(row.date, cur)
        }
      }
      rows = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
    }
    return rows.length > 0 ? rows : null
  } catch (e) {
    console.error("[Instantly] daily error:", e)
    return null
  }
}

/**
 * Fetch per-campaign analytics for the campaign filter dropdown.
 * Returns empty array if API key is missing or request fails.
 */
export async function getInstantlyCampaignAnalytics(
  startDate?: string,
  endDate?: string
): Promise<InstantlyCampaignAnalyticsItem[]> {
  const apiKey = getApiKey()
  if (!apiKey) return []

  const ids = [...INSTANTLY_ANALYTICS_CAMPAIGN_IDS]
  if (ids.length === 0) return []

  const query = buildParams(ids, startDate, endDate)
  const url = `${BASE_URL}/campaigns/analytics?${query}`

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      next: { revalidate: 60 },
    })

    if (!res.ok) {
      console.error("[Instantly] campaign analytics failed:", res.status, await res.text())
      return []
    }

    const data = (await res.json()) as InstantlyCampaignAnalyticsItem[]
    return Array.isArray(data) ? data : []
  } catch (e) {
    console.error("[Instantly] campaign analytics error:", e)
    return []
  }
}
