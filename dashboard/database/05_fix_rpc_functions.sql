-- Fix RPC Functions to avoid type casting errors (uuid vs text)

-- 3. Get Leads by Pipeline Stage
DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage;
CREATE OR REPLACE FUNCTION get_leads_by_pipeline_stage(p_status text DEFAULT NULL, p_limit int DEFAULT 100, p_offset int DEFAULT 0)
RETURNS TABLE (
    id text,
    contact_name text,
    company_name text,
    email text,
    phone text,
    status text,
    created_at timestamptz,
    last_called_at timestamptz,
    engagement_score bigint
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        l.id::text, l.contact_name, l.company_name, l.email, l.phone, l.status, l.created_at, l.last_called_at,
        ((CASE WHEN l.email_opened THEN 1 ELSE 0 END) + (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END))::bigint as engagement_score
    FROM leads l
    WHERE (p_status IS NULL OR l.status = p_status)
    ORDER BY l.created_at DESC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$ LANGUAGE plpgsql;

-- 8. Get Conversations with Leads
DROP FUNCTION IF EXISTS get_conversations_with_leads;
CREATE OR REPLACE FUNCTION get_conversations_with_leads(p_limit int DEFAULT 50, p_offset int DEFAULT 0)
RETURNS TABLE (
    id text,
    conversation_type text,
    call_summary text,
    call_transcript text,
    email_content text,
    created_at timestamptz,
    updated_at timestamptz,
    lead_id text,
    contact_name text,
    company_name text,
    email text,
    phone text,
    all_messages_content text,
    audio_file_url text
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        c.id::text, c.conversation_type, c.call_summary, c.call_transcript, c.email_content, c.created_at, c.updated_at,
        l.id::text as lead_id, l.contact_name, l.company_name, l.email, l.phone,
        c.all_messages_content, c.audio_file_url
    FROM conversations c
    LEFT JOIN leads l ON c.lead::text = l.id::text
    ORDER BY c.updated_at DESC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$ LANGUAGE plpgsql;

-- 4. Get Hot Leads (High Engagement)
DROP FUNCTION IF EXISTS get_hot_leads_analytics;
CREATE OR REPLACE FUNCTION get_hot_leads_analytics(p_limit int DEFAULT 10)
RETURNS TABLE (
    id text,
    contact_name text,
    company_name text,
    status text,
    engagement_score int
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        l.id::text, l.contact_name, l.company_name, l.status,
        (
            (CASE WHEN l.email_opened THEN 1 ELSE 0 END) +
            (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END) +
            (CASE WHEN l.sms_replied_to_or_not THEN 2 ELSE 0 END) +
            (CASE WHEN l.called_or_not = 'yes' THEN 1 ELSE 0 END)
        ) as engagement_score
    FROM leads l
    WHERE l.email_opened OR l.email_replied_to OR l.sms_replied_to_or_not
    ORDER BY engagement_score DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;
