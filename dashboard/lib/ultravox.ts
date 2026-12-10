/**
 * Ultravox AI API client (server-only).
 * Auth: X-API-Key header.
 * Docs: https://app.ultravox.ai
 */

const BASE_URL = "https://api.ultravox.ai/api"

function token(): string {
  return process.env.ULTRAVOX_API_KEY || ""
}

function headers() {
  return { "X-API-Key": token(), "Content-Type": "application/json" }
}

// All {BUSINESS_NAME} production agents (excludes tools_testing agent)
export const BUSINESS_AGENTS: Record<string, string> = {
  "00000000-0000-0000-0000-000000000201": "Closed Lost Leads Calling",
  "00000000-0000-0000-0000-000000000202": "Initial Cold Calling (no name)",
  "00000000-0000-0000-0000-000000000203": "MQL Leads Calling",
  "00000000-0000-0000-0000-000000000204": "Attendance Management",
  "00000000-0000-0000-0000-000000000205": "No-Show Follow-Up",
  "00000000-0000-0000-0000-000000000185": "Initial Cold Calling (with name)",
}

export const BUSINESS_AGENT_IDS = Object.keys(BUSINESS_AGENTS)

export interface UltravoxCall {
  callId: string
  created: string
  joined: string | null
  ended: string | null
  endReason: string | null
  billedDuration: string | null
  billingStatus: string
  model: string
  recordingEnabled: boolean
  systemPrompt?: string
}

export interface UltravoxCallMessage {
  role: string
  text: string
  medium: string
  callStageId: string
  timespan?: { start: string; end: string }
}

export interface UltravoxCallsPage {
  next: string | null
  previous: string | null
  total: number
  results: UltravoxCall[]
}

export interface UltravoxAgentStats {
  agentId: string
  agentName: string
  totalCalls: number
  callsFetched: number
  completedCalls: number
  hangupCalls: number
  maxDuration: string
}

export interface UltravoxOverallStats {
  totalCalls: number
  agentBreakdown: UltravoxAgentStats[]
  fetchedAt: string
}

export async function getUltravoxCalls(
  agentId?: string,
  pageSize = 100,
  cursor?: string
): Promise<UltravoxCallsPage | null> {
  const t = token()
  if (!t) return null
  try {
    const params = new URLSearchParams()
    params.set("pageSize", String(pageSize))
    if (agentId) params.set("agentId", agentId)
    if (cursor) params.set("cursor", cursor)
    const res = await fetch(`${BASE_URL}/calls?${params}`, {
      headers: headers(),
      next: { revalidate: 30 },
    })
    if (!res.ok) return null
    return res.json()
  } catch {
    return null
  }
}

export async function getUltravoxCallDetail(callId: string): Promise<UltravoxCall | null> {
  const t = token()
  if (!t) return null
  try {
    const res = await fetch(`${BASE_URL}/calls/${callId}`, {
      headers: headers(),
      next: { revalidate: 60 },
    })
    if (!res.ok) return null
    return res.json()
  } catch {
    return null
  }
}

export async function getUltravoxCallMessages(callId: string, pageSize = 100): Promise<UltravoxCallMessage[]> {
  const t = token()
  if (!t) return []
  try {
    const res = await fetch(`${BASE_URL}/calls/${callId}/messages?pageSize=${pageSize}`, {
      headers: headers(),
      next: { revalidate: 60 },
    })
    if (!res.ok) return []
    const data = await res.json()
    return (data.results || []) as UltravoxCallMessage[]
  } catch {
    return []
  }
}

export async function getUltravoxAgentDetails(agentId: string): Promise<{ agentId: string; name: string; systemPrompt?: string } | null> {
  const t = token()
  if (!t) return null
  try {
    const res = await fetch(`${BASE_URL}/agents/${agentId}`, {
      headers: headers(),
      next: { revalidate: 3600 },
    })
    if (!res.ok) return null
    const data = await res.json()
    return {
      agentId: data.agentId || agentId,
      name: data.name || BUSINESS_AGENTS[agentId] || "Unknown",
      systemPrompt: data.callTemplate?.systemPrompt || undefined,
    }
  } catch {
    return null
  }
}

/** Fetch total call count and per-agent breakdown for all {BUSINESS_NAME} agents. */
export async function getUltravoxOverallStats(): Promise<UltravoxOverallStats> {
  const t = token()
  const empty: UltravoxOverallStats = { totalCalls: 0, agentBreakdown: [], fetchedAt: new Date().toISOString() }
  if (!t) return empty

  // Fetch one page per agent to get totals (API doesn't support multi-agent filter)
  const agentResults = await Promise.all(
    BUSINESS_AGENT_IDS.map(async (agentId) => {
      try {
        const page = await getUltravoxCalls(agentId, 1)
        return { agentId, total: page?.total ?? 0 }
      } catch {
        return { agentId, total: 0 }
      }
    })
  )

  // NOTE: Ultravox API appears to return all org calls regardless of agentId filter.
  // We take the max total as the true total (deduplication).
  const maxTotal = Math.max(...agentResults.map((r) => r.total), 0)

  const agentBreakdown: UltravoxAgentStats[] = agentResults.map(({ agentId, total }) => ({
    agentId,
    agentName: BUSINESS_AGENTS[agentId] || "Unknown",
    totalCalls: total,
    callsFetched: 0,
    completedCalls: 0,
    hangupCalls: 0,
    maxDuration: "600s",
  }))

  return {
    totalCalls: maxTotal,
    agentBreakdown,
    fetchedAt: new Date().toISOString(),
  }
}
