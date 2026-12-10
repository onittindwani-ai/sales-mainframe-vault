"use server"

import { supabase } from "@/lib/supabase"
import { getDisplayStatus } from "@/app/lib/pipeline-statuses"

export interface Lead {
  id: string
  contact_name: string
  email: string
  phone: string
  company_name: string
  status: string
  created_at: string
  updated_at: string
  called_or_not?: string
  conversation?: any
  linkedin?: string
  website?: string
  job_title?: string
  industry?: string
  city?: string
  state?: string
  country?: string
  company_short_description?: string
  email_opened?: boolean
  email_sent?: boolean
  sms_replied_to_or_not?: boolean
  email_replied_to?: boolean
  engagement_score?: number
  // Campaign type fields
  "type of lead"?: string | null
  mqlLeadNewOrExisting?: "new" | "existing" | null
  outreach_status?: string | null
  cold_sms_status?: string | null
  cold_email_replied_to?: boolean | null
}

export type LeadTypeFilter = "all" | "mql" | "cold"

export interface PipelineStats {
  totalLeads: number
  newLeads: number
  contactedLeads: number
  repliedLeads: number
  bookedLeads: number
  replyRate: number
  conversionRate: number
}

// We no longer force statuses into a fixed set here; whatever
// is stored in the database is what the UI sees.

export async function getLeads(
  limit = 100,
  offset = 0,
  startDate?: string,
  endDate?: string,
  statusFilter?: string | null,
  leadTypeFilter?: LeadTypeFilter | null,
  searchQuery?: string,
): Promise<Lead[]> {
  try {
    const trimmed = (statusFilter || "").trim()
    const normalizedStatusFilter = trimmed && trimmed !== "all" ? trimmed : null
    const normalizedLeadType = leadTypeFilter && leadTypeFilter !== "all" ? leadTypeFilter : null
    const search = (searchQuery || "").trim()

    // When search is active, bypass RPC and query directly with ilike
    if (search) {
      let query = supabase
        .from('leads')
        .select('*')
        .or(`contact_name.ilike.%${search}%,company_name.ilike.%${search}%,email.ilike.%${search}%`)
        .order('updated_at', { ascending: false })
        .limit(limit)
        .range(offset, offset + limit - 1)

      if (startDate) query = query.gte('created_at_date', startDate)
      if (endDate) query = query.lte('created_at_date', endDate)
      if (normalizedLeadType === "mql") {
        query = query.in('mqlLeadNewOrExisting' as any, ['new', 'existing'])
      } else if (normalizedLeadType === "cold") {
        query = query.in('cold_sms_status' as any, ['active', 'completed'])
      }

      const { data, error } = await query
      if (error) throw error
      return (data || []).map((lead: any) => ({ ...lead, status: lead.status || "new" }))
    }

    const { data, error } = await supabase.rpc('get_leads_by_pipeline_stage', {
      p_limit: limit,
      p_offset: offset,
      p_start_date: startDate,
      p_end_date: endDate,
      p_status: normalizedStatusFilter,
    })

    if (error) {
      console.error("[SalesPipeline] ❌ RPC get_leads_by_pipeline_stage failed:", JSON.stringify(error, null, 2))
      const fetchSize = normalizedStatusFilter ? Math.min(limit * 20, 2000) : limit
      let query = supabase
        .from('leads')
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(fetchSize)
        .range(0, fetchSize - 1)

      if (startDate) query = query.gte('created_at_date', startDate)
      if (endDate) query = query.lte('created_at_date', endDate)
      if (normalizedLeadType === "mql") {
        query = query.in('mqlLeadNewOrExisting' as any, ['new', 'existing'])
      } else if (normalizedLeadType === "cold") {
        query = query.in('cold_sms_status' as any, ['active', 'completed'])
      }

      const { data: fallbackData, error: fallbackError } = await query
      if (fallbackError) throw fallbackError
      const raw = (fallbackData || []).map((lead: any) => ({ ...lead, status: lead.status || "new" }))
      const filtered = normalizedStatusFilter
        ? raw.filter((lead: any) => getDisplayStatus(lead.status) === normalizedStatusFilter)
        : raw
      return filtered.slice(offset, offset + limit)
    }

    let results = (data || []).map((lead: any) => ({ ...lead, status: lead.status || "new" }))
    if (normalizedLeadType === "mql") {
      results = results.filter((l: any) => l.mqlLeadNewOrExisting === "new" || l.mqlLeadNewOrExisting === "existing")
    } else if (normalizedLeadType === "cold") {
      results = results.filter((l: any) => l.cold_sms_status === "active" || l.cold_sms_status === "completed")
    }

    return results
  } catch (error) {
    console.error("[SalesPipeline] 💥 Exception in getLeads:", error instanceof Error ? error.message : JSON.stringify(error, null, 2))
    return []
  }
}

export async function updateLeadStatus(
  leadId: string,
  newStatus: string,
): Promise<{ success: boolean; message: string }> {
  try {
    const { error } = await supabase
      .from('leads')
      .update({
        status: newStatus,
        updated_at: new Date().toISOString()
      })
      .eq('id', leadId)

    if (error) throw error

    return {
      success: true,
      message: "Lead status updated successfully",
    }
  } catch (error) {
    console.error("💥 Error updating lead status:", error)
    return {
      success: false,
      message: "Failed to update lead status",
    }
  }
}

export async function deleteLead(leadId: string): Promise<{ success: boolean; message: string }> {
  try {
    const { error } = await supabase
      .from('leads')
      .delete()
      .eq('id', leadId)

    if (error) throw error

    return {
      success: true,
      message: "Lead deleted successfully",
    }
  } catch (error) {
    console.error("💥 Error deleting lead:", error)
    return {
      success: false,
      message: "Failed to delete lead",
    }
  }
}

export async function getLeadDetails(leadId: string) {
  try {
    const { data, error } = await supabase.rpc('get_lead_full_details', {
      p_lead_id: leadId
    })

    if (error) {
      console.error("[SalesPipeline] ❌ RPC get_lead_full_details failed:", JSON.stringify(error, null, 2))
      return {
        lead: null,
        conversations: [],
        calls: [],
        followups: [],
        sms_queue: [],
      }
    }

    const { data: spendData } = await supabase.rpc('get_lead_call_spend', {
      p_lead_id: leadId
    })

    // Ensure we always return a consistent object shape for the UI
    return {
      lead: data?.lead ?? null,
      conversations: data?.conversations ?? [],
      calls: data?.calls ?? [],
      followups: data?.followups ?? [],
      sms_queue: data?.sms_queue ?? [],
      total_call_spend: Number(spendData || 0)
    }
  } catch (error) {
    console.error("[SalesPipeline] 💥 Exception in getLeadDetails:", error)
    return {
      lead: null,
      conversations: [],
      calls: [],
      followups: [],
      sms_queue: [],
    }
  }
}

export async function getPipelineStats(
  startDate?: string,
  endDate?: string,
): Promise<PipelineStats> {
  try {
    const { data: funnel, error } = await supabase.rpc('get_funnel_stats', {
      p_start_date:
        startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      p_end_date:
        endDate || new Date().toISOString().split('T')[0],
    })

    if (error) throw error

    const stats = {
      totalLeads: 0,
      newLeads: 0,
      contactedLeads: 0,
      repliedLeads: 0,
      bookedLeads: 0,
      replyRate: 0,
      conversionRate: 0,
    }

    if (funnel) {
      funnel.forEach((f: any) => {
        const count = Number(f.count)
        const stage = (f.stage || "new") as string
        stats.totalLeads += count
        if (stage === "new") stats.newLeads += count
        if (stage === "contacted") stats.contactedLeads += count
        if (stage === "booked") stats.bookedLeads += count
      })
    }

    stats.replyRate = stats.totalLeads > 0 ? Math.round(((stats.repliedLeads + stats.bookedLeads) / stats.totalLeads) * 100) : 0
    stats.conversionRate = stats.totalLeads > 0 ? Math.round((stats.bookedLeads / stats.totalLeads) * 100) : 0

    return stats
  } catch (error) {
    console.error("💥 Error calculating pipeline stats:", error)
    return {
      totalLeads: 0,
      newLeads: 0,
      contactedLeads: 0,
      repliedLeads: 0,
      bookedLeads: 0,
      replyRate: 0,
      conversionRate: 0,
    }
  }
}

export async function getLeadsCount(
  startDate?: string,
  endDate?: string,
  statusFilter?: string | null,
  searchQuery?: string,
): Promise<number> {
  try {
    const trimmed = (statusFilter || "").trim()
    const normalizedStatusFilter = trimmed && trimmed !== "all" ? trimmed : null
    const search = (searchQuery || "").trim()

    // When search is active, count via direct query
    if (search) {
      let query = supabase
        .from("leads")
        .select("id", { count: "exact", head: true })
        .or(`contact_name.ilike.%${search}%,company_name.ilike.%${search}%,email.ilike.%${search}%`)
      if (startDate) query = query.gte("created_at_date", startDate)
      if (endDate) query = query.lte("created_at_date", endDate)
      const { count, error } = await query
      if (error) throw error
      return count ?? 0
    }

    const { data, error } = await supabase.rpc("get_leads_count_for_pipeline", {
      p_start_date: startDate || null,
      p_end_date: endDate || null,
      p_status: normalizedStatusFilter,
    })

    if (!error) {
      if (data !== null && typeof data === "number") return data
      if (Array.isArray(data) && data.length > 0) {
        const v = data[0]
        return typeof v === "number" ? v : Number(v) || 0
      }
    } else {
      console.error("[SalesPipeline] ❌ get_leads_count_for_pipeline error:", error)
    }

    let query = supabase.from("leads").select("id, status").order("updated_at", { ascending: false }).limit(5000)
    if (startDate) query = query.gte("created_at_date", startDate)
    if (endDate) query = query.lte("created_at_date", endDate)
    const { data: rows } = await query
    const list = (rows || []).map((r: any) => ({ ...r, status: r.status || "new" }))
    const filtered = normalizedStatusFilter
      ? list.filter((lead: any) => getDisplayStatus(lead.status) === normalizedStatusFilter)
      : list
    return filtered.length
  } catch (error) {
    console.error("[SalesPipeline] 💥 getLeadsCount exception:", error)
    return 0
  }
}

