"use server"

import { getLeads, type Lead } from "./sales-pipeline"

export interface ConvertedLead extends Lead {
  conversionChannel: "call" | "email" | "sms"
  convertedDate?: string
}

interface ConvertedLeadOptions {
  startDate?: string
  endDate?: string
}

export async function getTopConvertedLeadsByChannel(
  channel: "call" | "email" | "sms",
  limit = 5,
  options?: ConvertedLeadOptions,
): Promise<ConvertedLead[]> {
  try {
    const allLeads = await getLeads()
    const start = options?.startDate ? new Date(options.startDate) : null
    const end = options?.endDate ? new Date(options.endDate) : null
    if (start) start.setHours(0, 0, 0, 0)
    if (end) end.setHours(23, 59, 59, 999)

    const filteredLeads = allLeads.filter((lead) => {
      if (!start && !end) return true
      const rawDate = lead.updated_at_date || lead.updated_at || lead.created_at_date || lead.created_at
      if (!rawDate) return false
      const date = new Date(rawDate)
      if (isNaN(date.getTime())) return false
      if (start && date < start) return false
      if (end && date > end) return false
      return true
    })
    
    // Filter leads converted through the specified channel
    const convertedLeads = filteredLeads
      .filter((lead) => {
        const isBooked = lead.status === "booked" || lead.status === "appointment booked"
        
        if (!isBooked) return false
        
        // Check channel-specific conversion indicators
        if (channel === "call") {
          return lead.called_or_not === true
        } else if (channel === "email") {
          return lead.email_sent === true
        } else if (channel === "sms") {
          return lead.messaged_or_not === true || lead.sms_messages_sent
        }
        
        return false
      })
      .map((lead): ConvertedLead => {
        const convertedDate = lead.updated_at_date || lead.updated_at || lead.created_at_date || lead.created_at
        
        return {
          ...lead,
          conversionChannel: channel,
          convertedDate,
        }
      })
      .sort((a, b) => {
        // Sort by most recently converted
        const dateA = a.convertedDate ? new Date(a.convertedDate).getTime() : 0
        const dateB = b.convertedDate ? new Date(b.convertedDate).getTime() : 0
        return dateB - dateA
      })
      .slice(0, limit)
    
    return convertedLeads
  } catch (error) {
    console.error(`Error fetching top converted leads for ${channel}:`, error)
    return []
  }
}

