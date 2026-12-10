"use server"

import { supabase } from "@/lib/supabase"

function mapRowToConversation(c: any): ConversationData {
  const hasRpcShape = c != null && 'lead_id' in c
  return {
    id: c.id,
    conversation_type: c.conversation_type,
    call_summary: c.call_summary,
    call_transcript: c.call_transcript,
    email_content: c.email_content,
    all_messages_content: c.all_messages_content,
    audio_file_url: c.audio_file_url,
    created_at: c.created_at,
    updated_at: c.updated_at,
    first_message_sent: c.first_message_sent,
    second_message_sent: c.second_message_sent,
    third_message_sent: c.third_message_sent,
    lead: hasRpcShape
      ? {
          id: c.lead_id,
          contact_name: c.contact_name,
          company_name: c.company_name,
          email: c.email,
          phone: c.phone,
          status: c.lead_status,
          lead_type: c.lead_type ?? c["type of lead"] ?? null,
          mql_new_or_existing: c.mql_new_or_existing ?? c.mqlLeadNewOrExisting ?? null,
        }
      : {
          ...(c.leads || { id: c.lead, contact_name: "Unknown", company_name: "N/A" }),
          status: c.leads?.status,
          lead_type: c.leads?.["type of lead"] ?? null,
          mql_new_or_existing: c.leads?.mqlLeadNewOrExisting ?? null,
        }
  }
}

export interface ConversationData {
  id: string
  conversation_type: string
  call_summary?: string
  call_transcript?: string
  email_content?: string
  all_messages_content?: string
  audio_file_url?: string
  created_at: string
  updated_at: string
  first_message_sent?: string
  second_message_sent?: string
  third_message_sent?: string
  lead: {
    id: string
    contact_name: string
    company_name: string
    email?: string
    phone?: string
    status?: string
    lead_type?: string | null
    mql_new_or_existing?: string | null
  }
}

export async function getConversations(
  limit = 50,
  offset = 0,
  startDate?: string,
  endDate?: string,
  statusFilter?: string,
  conversationTypeFilter?: string,
  searchQuery?: string,
  leadTypeFilter?: string,
): Promise<ConversationData[]> {
  try {
    const search = searchQuery && searchQuery.trim() ? searchQuery.trim() : null
    const normalizedLeadType = leadTypeFilter && leadTypeFilter !== "all" ? leadTypeFilter : null
    const { data, error } = await supabase.rpc('get_conversations_with_leads', {
      p_limit: limit,
      p_offset: offset,
      p_start_date: startDate,
      p_end_date: endDate,
      p_status: statusFilter && statusFilter !== 'all' ? statusFilter : null,
      p_conversation_type: conversationTypeFilter && conversationTypeFilter !== 'all' ? conversationTypeFilter : null,
      p_search: search
    })

    if (error) {
      console.error("[Conversations] ❌ Error fetching conversations via RPC 'get_conversations_with_leads':", JSON.stringify(error, null, 2))
      // Fallback to basic fetch if RPC doesn't exist yet
      console.log("[Conversations] 🔄 Falling back to basic fetch on 'conversations' table...")
      
      let query = supabase
        .from('conversations')
        .select(`
          *,
          leads:lead (
            id, contact_name, company_name, email, phone, status
          )
        `)
        .order('updated_at', { ascending: false })
        .limit(limit)
        .range(offset, offset + limit - 1)

      if (startDate) query = query.gte('created_at', `${startDate}T00:00:00`)
      if (endDate) query = query.lte('created_at', `${endDate}T23:59:59`)

      const { data: fallbackData, error: fallbackError } = await query

      if (fallbackError) {
        console.error("[Conversations] ❌ Fallback query on 'conversations' table failed:", JSON.stringify(fallbackError, null, 2))
        throw fallbackError
      }
      
      console.log(`[Conversations] ✅ Fallback query successful. Retrieved ${fallbackData?.length || 0} records.`)
      return (fallbackData || []).map((c: any) => mapRowToConversation(c))
    }

    console.log(`[Conversations] ✅ RPC 'get_conversations_with_leads' successful. Retrieved ${data?.length || 0} records.`)
    let rows = (data || []).map((c: any) => mapRowToConversation(c))
    if (normalizedLeadType === "mql") {
      rows = rows.filter(r => r.lead.mql_new_or_existing === "new" || r.lead.mql_new_or_existing === "existing")
    } else if (normalizedLeadType === "cold") {
      rows = rows.filter(r => r.lead.mql_new_or_existing == null)
    }
    return rows
  } catch (error) {
    console.error("[Conversations] 💥 Exception in getConversations:", error instanceof Error ? error.message : JSON.stringify(error, null, 2))
    return []
  }
}

export async function getConversationById(id: string): Promise<ConversationData | null> {
  try {
    const { data, error } = await supabase.rpc('get_conversation_by_id', {
      p_conversation_id: id
    })
    if (error) {
      console.error("[Conversations] ❌ get_conversation_by_id error:", error)
      return null
    }
    const row = Array.isArray(data) ? data[0] : data
    if (!row) return null
    return mapRowToConversation(row)
  } catch (error) {
    console.error("[Conversations] 💥 getConversationById exception:", error)
    return null
  }
}

export async function deleteConversation(id: string): Promise<{ success: boolean; message: string }> {
  try {
    const { error } = await supabase
      .from('conversations')
      .delete()
      .eq('id', id)

    if (error) throw error

    return {
      success: true,
      message: "Conversation deleted successfully",
    }
  } catch (error) {
    console.error("💥 Error deleting conversation:", error)
    return {
      success: false,
      message: "Failed to delete conversation",
    }
  }
}
