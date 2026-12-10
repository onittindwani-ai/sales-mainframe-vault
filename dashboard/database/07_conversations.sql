-- Conversations: dedicated RPCs for list (with accurate filters) and detail.
-- Run after 04_rpc_functions.sql. Replaces get_conversations_with_leads with a version
-- that returns audio_file_url, all_messages_content, and uses case-insensitive status filter.

-- Drop existing overloads so we can change return type
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text, text, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int);

-- List conversations with filters (date via created_at_date), lead status case-insensitive,
-- optional type, and optional full-database search across lead + conversation content.
CREATE OR REPLACE FUNCTION get_conversations_with_leads(
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_status text DEFAULT NULL,
    p_conversation_type text DEFAULT NULL,
    p_search text DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    conversation_type text,
    call_summary text,
    call_transcript text,
    email_content text,
    created_at timestamptz,
    updated_at timestamptz,
    lead_id uuid,
    contact_name text,
    company_name text,
    email text,
    phone text,
    lead_status text,
    audio_file_url text,
    all_messages_content text,
    first_message_sent text,
    second_message_sent text,
    third_message_sent text
) AS $$
DECLARE
    v_search text := NULLIF(TRIM(p_search), '');
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
BEGIN
    RETURN QUERY
    SELECT
        c.id,
        c.conversation_type,
        c.call_summary,
        c.call_transcript,
        c.email_content,
        c.created_at,
        c.updated_at,
        l.id AS lead_id,
        l.contact_name,
        l.company_name,
        l.email,
        l.phone,
        TRIM(l.status)::text AS lead_status,
        c.audio_file_url,
        c.all_messages_content,
        c.first_message_sent,
        c.second_message_sent,
        c.third_message_sent
    FROM conversations c
    LEFT JOIN leads l ON c.lead::uuid = l.id
    WHERE (p_start_date IS NULL OR COALESCE(c.created_at_date, (c.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(c.created_at_date, (c.created_at)::date) <= p_end_date)
      AND (
          p_status IS NULL OR p_status = ''
          OR replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%' || v_norm_status || '%'
          OR (v_norm_status = 'smssequencestarted' AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%smssequenceinitiated%')
      )
      AND (p_conversation_type IS NULL OR p_conversation_type = '' OR LOWER(TRIM(COALESCE(c.conversation_type, ''))) = LOWER(TRIM(p_conversation_type)))
      AND (
          v_search IS NULL
          OR position(lower(v_search) IN lower(COALESCE(l.contact_name, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(l.company_name, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(l.email, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(l.phone, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(c.call_summary, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(c.email_content, ''))) > 0
          OR position(lower(v_search) IN lower(COALESCE(c.all_messages_content, ''))) > 0
      )
    ORDER BY c.updated_at DESC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$ LANGUAGE plpgsql;

-- Get single conversation by ID (full details for detail panel)
CREATE OR REPLACE FUNCTION get_conversation_by_id(p_conversation_id uuid)
RETURNS TABLE (
    id uuid,
    conversation_type text,
    call_summary text,
    call_transcript text,
    email_content text,
    created_at timestamptz,
    updated_at timestamptz,
    lead_id uuid,
    contact_name text,
    company_name text,
    email text,
    phone text,
    lead_status text,
    audio_file_url text,
    all_messages_content text,
    first_message_sent text,
    second_message_sent text,
    third_message_sent text
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.id,
        c.conversation_type,
        c.call_summary,
        c.call_transcript,
        c.email_content,
        c.created_at,
        c.updated_at,
        l.id AS lead_id,
        l.contact_name,
        l.company_name,
        l.email,
        l.phone,
        TRIM(l.status)::text AS lead_status,
        c.audio_file_url,
        c.all_messages_content,
        c.first_message_sent,
        c.second_message_sent,
        c.third_message_sent
    FROM conversations c
    LEFT JOIN leads l ON c.lead::uuid = l.id
    WHERE c.id = p_conversation_id;
END;
$$ LANGUAGE plpgsql;
