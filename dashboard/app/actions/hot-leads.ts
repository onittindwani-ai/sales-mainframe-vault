"use server"

import { getLeads, type Lead } from "./sales-pipeline"

export interface HotLead extends Lead {
  priority: number
  lastActivity?: string
  needsFollowUp: boolean
}

interface HotLeadOptions {
  startDate?: string
  endDate?: string
}

export async function getHotLeads(limit = 5, options?: HotLeadOptions): Promise<HotLead[]> {
  try {
    const allLeads = await getLeads()
    const start = options?.startDate ? new Date(options.startDate) : null
    const end = options?.endDate ? new Date(options.endDate) : null
    if (start) start.setHours(0, 0, 0, 0)
    if (end) end.setHours(23, 59, 59, 999)

    const isWithinRange = (lead: Lead) => {
      if (!start && !end) return true
      const rawDate = lead.updated_at_date || lead.updated_at || lead.created_at_date || lead.created_at
      if (!rawDate) return false
      const date = new Date(rawDate)
      if (isNaN(date.getTime())) return false
      if (start && date < start) return false
      if (end && date > end) return false
      return true
    }

    const filteredLeads = allLeads.filter(isWithinRange)
    
    // Filter and score leads that need follow-up
    const hotLeads = filteredLeads
      .map((lead): HotLead => {
        let priority = 0
        let needsFollowUp = false
        
        // High priority indicators
        if (lead.email_opened === true) priority += 3
        if (lead.email_replied_to === true) priority += 5
        if (lead.status === "replied" || lead.status === "contacted") priority += 3
        if (lead.called_or_not === true && lead.status !== "booked") priority += 2
        if (lead.email_opened_count && lead.email_opened_count > 0) priority += lead.email_opened_count
        if (lead.replied_to_emails_count && lead.replied_to_emails_count > 0) priority += lead.replied_to_emails_count * 2
        
        // Needs follow-up if:
        // - Replied but not booked
        // - Opened emails but not replied
        // - Contacted but not replied
        needsFollowUp = 
          (lead.status === "replied" && lead.status !== "booked") ||
          (lead.email_opened === true && lead.email_replied_to !== true) ||
          (lead.status === "contacted" && lead.status !== "replied" && lead.status !== "booked")
        
        // Get last activity date
        const lastActivity = lead.updated_at_date || lead.updated_at || lead.created_at_date || lead.created_at
        
        return {
          ...lead,
          priority,
          lastActivity,
          needsFollowUp,
        }
      })
      .filter(lead => lead.needsFollowUp || lead.priority > 0)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, limit)
    
    return hotLeads
  } catch (error) {
    console.error("Error fetching hot leads:", error)
    return []
  }
}

