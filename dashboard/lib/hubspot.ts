const HUBSPOT_BASE = "https://api.hubapi.com"

function token(): string {
  return process.env.HUBSPOT_PRIVATE_APP_TOKEN || ""
}

const KNOWN_OWNERS: Record<string, string> = {
  "owner-1": "{REP_NAME_1}",
  "owner-2": "{REP_NAME_2}",
  "owner-3": "{REP_NAME_3}",
  "owner-4": "{REP_NAME_4}",
  "owner-5": "{REP_NAME_5}",
  "owner-6": "{REP_NAME_6}",
}

export interface HubSpotContact {
  id: string
  properties: {
    firstname?: string
    lastname?: string
    email?: string
    phone?: string
    company?: string
    hs_lead_status?: string
    hubspot_owner_id?: string
    lifecyclestage?: string
    notes_last_updated?: string
    num_contacted_notes?: string
    recent_conversion_event_name?: string
    hs_email_last_open_date?: string
  }
}

export interface HubSpotMeeting {
  id: string
  properties: {
    hs_meeting_title?: string
    hs_meeting_start_time?: string
    hs_meeting_outcome?: string
    hs_meeting_body?: string
  }
}

export interface HubSpotNote {
  id: string
  properties: {
    hs_note_body?: string
    hs_timestamp?: string
  }
}

export async function getHubSpotContact(vid: string): Promise<HubSpotContact | null> {
  const t = token()
  if (!t || !vid) return null
  try {
    const res = await fetch(
      `${HUBSPOT_BASE}/crm/v3/objects/contacts/${vid}?properties=firstname,lastname,email,phone,company,hs_lead_status,hubspot_owner_id,lifecyclestage,notes_last_updated,num_contacted_notes,recent_conversion_event_name,hs_email_last_open_date`,
      {
        headers: { Authorization: `Bearer ${t}` },
        next: { revalidate: 3600 },
      }
    )
    if (!res.ok) return null
    return res.json()
  } catch {
    return null
  }
}

export async function getHubSpotContactMeetings(vid: string): Promise<HubSpotMeeting[]> {
  const t = token()
  if (!t || !vid) return []
  try {
    const assocRes = await fetch(
      `${HUBSPOT_BASE}/crm/v3/objects/contacts/${vid}/associations/meetings?limit=10`,
      { headers: { Authorization: `Bearer ${t}` } }
    )
    if (!assocRes.ok) return []
    const { results } = await assocRes.json()
    const meetingIds: string[] = (results || []).map((r: { id: string }) => r.id).slice(0, 5)
    if (!meetingIds.length) return []
    const meetings = await Promise.all(
      meetingIds.map((id) =>
        fetch(
          `${HUBSPOT_BASE}/crm/v3/objects/meetings/${id}?properties=hs_meeting_title,hs_meeting_start_time,hs_meeting_outcome,hs_meeting_body`,
          { headers: { Authorization: `Bearer ${t}` } }
        ).then((r) => (r.ok ? r.json() : null))
      )
    )
    return meetings.filter(Boolean)
  } catch {
    return []
  }
}

export async function getHubSpotContactNotes(vid: string): Promise<HubSpotNote[]> {
  const t = token()
  if (!t || !vid) return []
  try {
    const assocRes = await fetch(
      `${HUBSPOT_BASE}/crm/v3/objects/contacts/${vid}/associations/notes?limit=10`,
      { headers: { Authorization: `Bearer ${t}` } }
    )
    if (!assocRes.ok) return []
    const { results } = await assocRes.json()
    const noteIds: string[] = (results || []).map((r: { id: string }) => r.id).slice(0, 5)
    if (!noteIds.length) return []
    const notes = await Promise.all(
      noteIds.map((id) =>
        fetch(
          `${HUBSPOT_BASE}/crm/v3/objects/notes/${id}?properties=hs_note_body,hs_timestamp`,
          { headers: { Authorization: `Bearer ${t}` } }
        ).then((r) => (r.ok ? r.json() : null))
      )
    )
    return notes.filter(Boolean)
  } catch {
    return []
  }
}

export async function getHubSpotOwnerName(ownerId: string): Promise<string> {
  if (!ownerId) return "Unknown"
  if (KNOWN_OWNERS[ownerId]) return KNOWN_OWNERS[ownerId]
  const t = token()
  if (!t) return "Unknown"
  try {
    const res = await fetch(`${HUBSPOT_BASE}/crm/v3/owners/${ownerId}`, {
      headers: { Authorization: `Bearer ${t}` },
      next: { revalidate: 86400 },
    })
    if (!res.ok) return "Unknown"
    const data = await res.json()
    return [data.firstName, data.lastName].filter(Boolean).join(" ") || "Unknown"
  } catch {
    return "Unknown"
  }
}
