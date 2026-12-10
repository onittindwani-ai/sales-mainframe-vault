"use server"

import "server-only"
import { supabase } from "@/lib/supabase"
import {
  getHubSpotContact,
  getHubSpotContactMeetings,
  getHubSpotContactNotes,
  getHubSpotOwnerName,
  type HubSpotContact,
  type HubSpotMeeting,
  type HubSpotNote,
} from "@/lib/hubspot"

export interface Lead {
  id: string
  contact_name: string | null
  email: string | null
  phone: string | null
  status: string | null
  company_name: string | null
}

export interface LeadHubSpotData {
  contact: HubSpotContact | null
  meetings: HubSpotMeeting[]
  notes: HubSpotNote[]
  ownerName: string
  hubspotUrl: string | null
}

export async function getAllLeads(): Promise<Lead[]> {
  return []
}

export async function getLeadHubSpotData(leadId: string): Promise<LeadHubSpotData | null> {
  try {
    const { data: lead, error } = await supabase
      .from("leads")
      .select("hubspot_contact_vid, hubspot_contact_url")
      .eq("id", leadId)
      .single()

    if (error || !lead?.hubspot_contact_vid) return null

    const vid = String(lead.hubspot_contact_vid)
    const [contact, meetings, notes] = await Promise.all([
      getHubSpotContact(vid),
      getHubSpotContactMeetings(vid),
      getHubSpotContactNotes(vid),
    ])

    const ownerId = contact?.properties?.hubspot_owner_id ?? ""
    const ownerName = ownerId ? await getHubSpotOwnerName(ownerId) : "Unknown"

    return {
      contact,
      meetings,
      notes,
      ownerName,
      hubspotUrl: lead.hubspot_contact_url ?? null,
    }
  } catch {
    return null
  }
}
