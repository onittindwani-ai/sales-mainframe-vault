-- =============================================================================
-- Fix Contacted status filter everywhere it touches conversations: use same
-- 5-stage display status as pipeline (15). Run after 15.
-- Applies to: Conversations list + count. Sales Pipeline + Campaign leads
-- already use this logic in 15 (get_leads_by_pipeline_stage, get_leads_by_leadlist).
-- =============================================================================

DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text, text, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int, date, date, text);
DROP FUNCTION IF EXISTS get_conversations_with_leads(int, int);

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
    CROSS JOIN LATERAL (
        SELECT CASE
            WHEN l.id IS NULL THEN 'contacted'
            WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
                OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                    AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
            ELSE 'contacted'
        END AS disp
    ) AS norm
    WHERE (p_start_date IS NULL OR COALESCE(c.created_at_date, (c.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(c.created_at_date, (c.created_at)::date) <= p_end_date)
      AND (
          p_status IS NULL OR p_status = ''
          OR norm.disp = v_norm_status
          OR (v_norm_status = 'smssequencestarted' AND norm.disp = 'contacted')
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

COMMENT ON FUNCTION get_conversations_with_leads(int, int, date, date, text, text, text) IS 'List conversations with lead info. Status filter uses 5-stage display status (contacted = call initiated, sms sent, etc.).';

-- get_conversations_count: same 5-stage display status for status filter (AI tool + consistency)
DROP FUNCTION IF EXISTS get_conversations_count(date, date, text);
CREATE OR REPLACE FUNCTION get_conversations_count(p_start_date date, p_end_date date, p_status text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_end_ts timestamptz := (p_end_date + INTERVAL '1 day')::timestamptz;
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
    v_count bigint;
BEGIN
    SELECT COUNT(*)::bigint INTO v_count
    FROM conversations c
    LEFT JOIN leads l ON c.lead::uuid = l.id
    CROSS JOIN LATERAL (
        SELECT CASE
            WHEN l.id IS NULL THEN 'contacted'
            WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
                OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                    AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
            WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
            ELSE 'contacted'
        END AS disp
    ) AS norm
    WHERE c.created_at >= p_start_date::timestamptz AND c.created_at < v_end_ts
      AND (p_status IS NULL OR p_status = '' OR norm.disp = v_norm_status);
    RETURN jsonb_build_object('count', COALESCE(v_count, 0));
END;
$$;
COMMENT ON FUNCTION get_conversations_count(date, date, text) IS 'AI tool: count conversations in date range. Status filter uses 5-stage display status (same as pipeline).';

-- =============================================================================
-- Sales Pipeline: same 5-stage display status so "Contacted" works here too.
-- (If 15 was not run, or DB still has an older version, this ensures consistency.)
-- =============================================================================

DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage(text, int, int, date, date);
DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage(int, int, date, date, text);
DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage(int, int);
CREATE OR REPLACE FUNCTION get_leads_by_pipeline_stage(
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_status text DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    contact_name text,
    company_name text,
    email text,
    phone text,
    status text,
    created_at timestamptz,
    updated_at timestamptz,
    last_called_at timestamptz,
    engagement_score bigint,
    job_title text
) AS $$
DECLARE
    v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
    v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
BEGIN
    RETURN QUERY
    SELECT
        l.id,
        l.contact_name,
        l.company_name,
        l.email,
        l.phone,
        TRIM(l.status)::text,
        l.created_at,
        l.updated_at,
        l.last_called_at,
        (
            (CASE WHEN l.email_opened THEN 1 ELSE 0 END) +
            (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END) +
            (CASE WHEN l.sms_replied_to_or_not THEN 2 ELSE 0 END) +
            (CASE WHEN l.called_or_not = 'yes' THEN 1 ELSE 0 END)
        )::bigint AS engagement_score,
        l.job_title
    FROM leads l
    CROSS JOIN LATERAL (
      SELECT CASE
          WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%' AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
          ELSE 'contacted'
      END AS disp
    ) AS norm
    WHERE (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
      AND (p_status IS NULL OR p_status = '' OR norm.disp = v_norm_status)
    ORDER BY l.updated_at DESC NULLS LAST, l.created_at DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$ LANGUAGE plpgsql STABLE;

DROP FUNCTION IF EXISTS get_leads_count_for_pipeline(date, date, text);
CREATE OR REPLACE FUNCTION get_leads_count_for_pipeline(
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_status text DEFAULT NULL
)
RETURNS bigint AS $$
DECLARE
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
    v_count bigint;
BEGIN
    SELECT COUNT(*)::bigint INTO v_count
    FROM leads l
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
          OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%' AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
        ELSE 'contacted'
      END AS disp
    ) AS norm
    WHERE (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
      AND (p_status IS NULL OR p_status = '' OR norm.disp = v_norm_status);
    RETURN COALESCE(v_count, 0);
END;
$$ LANGUAGE plpgsql STABLE;
