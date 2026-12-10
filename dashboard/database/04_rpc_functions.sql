-- RPC functions for {BUSINESS_NAME} Dashboard

-- 1. Get Dashboard Summary Stats
-- Combines metrics from calls, emails, and sms tables
CREATE OR REPLACE FUNCTION get_dashboard_summary_stats(p_start_date date, p_end_date date)
RETURNS jsonb AS $$
DECLARE
    v_calls_total bigint;
    v_calls_appointments bigint;
    v_emails_total bigint;
    v_emails_appointments bigint;
    v_sms_total bigint;
    v_sms_appointments bigint;
    v_total_leads bigint;
BEGIN
    -- Calls stats (guard against non-numeric text or empty strings)
    SELECT
        COALESCE(SUM(CASE WHEN calls_sent::text ~ '^[0-9]+$' THEN calls_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END), 0)
    INTO v_calls_total, v_calls_appointments
    FROM call_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    -- Emails stats
    SELECT
        COALESCE(SUM(CASE WHEN emails_sent::text ~ '^[0-9]+$' THEN emails_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN email_meetings_booked::text ~ '^[0-9]+$' THEN email_meetings_booked::bigint ELSE 0 END), 0)
    INTO v_emails_total, v_emails_appointments
    FROM email_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    -- SMS stats
    SELECT
        COALESCE(SUM(CASE WHEN messages_sent::text ~ '^[0-9]+$' THEN messages_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END), 0)
    INTO v_sms_total, v_sms_appointments
    FROM sms_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    -- Total leads contacted
    SELECT COUNT(*) INTO v_total_leads
    FROM leads
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    RETURN jsonb_build_object(
        'calls', jsonb_build_object('total', v_calls_total, 'appointments', v_calls_appointments),
        'emails', jsonb_build_object('total', v_emails_total, 'appointments', v_emails_appointments),
        'sms', jsonb_build_object('total', v_sms_total, 'appointments', v_sms_appointments),
        'total_leads', v_total_leads,
        'total_appointments', v_calls_appointments + v_emails_appointments + v_sms_appointments
    );
END;
$$ LANGUAGE plpgsql;

-- 2. Get Outreach Performance Trends
-- Returns data grouped by date for charts
CREATE OR REPLACE FUNCTION get_outreach_performance_trends(p_start_date date, p_end_date date)
RETURNS TABLE (
    date date,
    calls_sent bigint,
    emails_sent bigint,
    sms_sent bigint,
    appointments_booked bigint
) AS $$
BEGIN
    RETURN QUERY
    WITH date_series AS (
        SELECT generate_series(p_start_date, p_end_date, '1 day'::interval)::date AS d
    ),
    c_stats AS (
        SELECT
            created_at_date,
            SUM(CASE WHEN calls_sent::text ~ '^[0-9]+$' THEN calls_sent::bigint ELSE 0 END) as calls_total,
            SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END) as calls_appts
        FROM call_analytics
        GROUP BY created_at_date
    ),
    e_stats AS (
        SELECT
            created_at_date,
            SUM(CASE WHEN emails_sent::text ~ '^[0-9]+$' THEN emails_sent::bigint ELSE 0 END) as emails_total,
            SUM(CASE WHEN email_meetings_booked::text ~ '^[0-9]+$' THEN email_meetings_booked::bigint ELSE 0 END) as emails_appts
        FROM email_analytics
        GROUP BY created_at_date
    ),
    s_stats AS (
        SELECT
            created_at_date,
            SUM(CASE WHEN messages_sent::text ~ '^[0-9]+$' THEN messages_sent::bigint ELSE 0 END) as sms_total,
            SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END) as sms_appts
        FROM sms_analytics
        GROUP BY created_at_date
    )
    SELECT 
        ds.d,
        COALESCE(cs.calls_total, 0)::bigint,
        COALESCE(es.emails_total, 0)::bigint,
        COALESCE(ss.sms_total, 0)::bigint,
        (COALESCE(cs.calls_appts, 0) + COALESCE(es.emails_appts, 0) + COALESCE(ss.sms_appts, 0))::bigint
    FROM date_series ds
    LEFT JOIN c_stats cs ON ds.d = cs.created_at_date
    LEFT JOIN e_stats es ON ds.d = es.created_at_date
    LEFT JOIN s_stats ss ON ds.d = ss.created_at_date
    ORDER BY ds.d;
END;
$$ LANGUAGE plpgsql;

-- 3. Get Leads by Pipeline Stage
-- Efficiently fetches leads for the kanban or list view
CREATE OR REPLACE FUNCTION get_leads_by_pipeline_stage(
    p_status text DEFAULT NULL, 
    p_limit int DEFAULT 50, 
    p_offset int DEFAULT 0,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    contact_name text,
    company_name text,
    email text,
    phone text,
    status text,
    created_at timestamptz,
    last_called_at timestamptz,
    engagement_score bigint
) AS $$
DECLARE
    v_limit int := LEAST(GREATEST(p_limit, 1), 500); -- clamp between 1 and 500
    v_offset int := GREATEST(p_offset, 0);
    v_start date;
    v_end date;
BEGIN
    -- Normalise and validate dates
    IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL THEN
        IF p_start_date <= p_end_date THEN
            v_start := p_start_date;
            v_end := p_end_date;
        ELSE
            -- swap if passed in reversed order
            v_start := p_end_date;
            v_end := p_start_date;
        END IF;
    ELSE
        v_start := p_start_date;
        v_end := p_end_date;
    END IF;

    RETURN QUERY
    SELECT 
        l.id,
        l.contact_name,
        l.company_name,
        l.email,
        l.phone,
        l.status,
        l.created_at,
        l.last_called_at,
        (
            (CASE WHEN l.email_opened THEN 1 ELSE 0 END) +
            (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END)
        )::bigint AS engagement_score
    FROM leads l
    WHERE (p_status IS NULL OR l.status = p_status)
      AND (v_start IS NULL OR l.created_at_date >= v_start)
      AND (v_end IS NULL OR l.created_at_date <= v_end)
    ORDER BY l.created_at DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$ LANGUAGE plpgsql;

-- 4. Get Hot Leads (High Engagement)
CREATE OR REPLACE FUNCTION get_hot_leads_analytics(
    p_limit int DEFAULT 10,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    contact_name text,
    company_name text,
    status text,
    engagement_score int
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        l.id, l.contact_name, l.company_name, l.status,
        (
            (CASE WHEN l.email_opened THEN 1 ELSE 0 END) +
            (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END) +
            (CASE WHEN l.sms_replied_to_or_not THEN 2 ELSE 0 END) +
            (CASE WHEN l.called_or_not = 'yes' THEN 1 ELSE 0 END)
        ) as engagement_score
    FROM leads l
    WHERE (l.email_opened OR l.email_replied_to OR l.sms_replied_to_or_not)
      AND (p_start_date IS NULL OR l.created_at_date >= p_start_date)
      AND (p_end_date IS NULL OR l.created_at_date <= p_end_date)
    ORDER BY engagement_score DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- 5. Get Funnel Stats
CREATE OR REPLACE FUNCTION get_funnel_stats(p_start_date date, p_end_date date)
RETURNS TABLE (
    stage text,
    count bigint
) AS $$
DECLARE
    v_start date;
    v_end date;
BEGIN
    -- Normalise date range
    IF p_start_date <= p_end_date THEN
        v_start := p_start_date;
        v_end := p_end_date;
    ELSE
        v_start := p_end_date;
        v_end := p_start_date;
    END IF;

    RETURN QUERY
    SELECT
        COALESCE(status, 'new') AS stage,
        COUNT(*) AS count
    FROM leads
    WHERE created_at_date BETWEEN v_start AND v_end
    GROUP BY COALESCE(status, 'new');
END;
$$ LANGUAGE plpgsql;

-- 6. Get Region Performance Stats
CREATE OR REPLACE FUNCTION get_region_performance_stats(
    p_limit int DEFAULT 10,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS TABLE (
    region text,
    total_leads bigint,
    appointments bigint
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        COALESCE(state, 'Unknown') as region,
        COUNT(*) as total_leads,
        COUNT(*) FILTER (WHERE status = 'booked') as appointments
    FROM leads
    WHERE (p_start_date IS NULL OR created_at_date >= p_start_date)
      AND (p_end_date IS NULL OR created_at_date <= p_end_date)
    GROUP BY region
    ORDER BY total_leads DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- 8. Get Conversations with Leads (includes lead status for filtering)
CREATE OR REPLACE FUNCTION get_conversations_with_leads(
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_status text DEFAULT NULL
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
    lead_status text
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.id, c.conversation_type, c.call_summary, c.call_transcript, c.email_content, c.created_at, c.updated_at,
        l.id AS lead_id, l.contact_name, l.company_name, l.email, l.phone,
        TRIM(l.status)::text AS lead_status
    FROM conversations c
    LEFT JOIN leads l ON c.lead::uuid = l.id
    WHERE (p_start_date IS NULL OR c.created_at >= p_start_date::timestamptz)
      AND (p_end_date IS NULL OR c.created_at <= (p_end_date + 1)::timestamptz)
      AND (p_status IS NULL OR p_status = '' OR TRIM(l.status) = p_status)
    ORDER BY c.updated_at DESC
    LIMIT p_limit
    OFFSET p_offset;
END;
$$ LANGUAGE plpgsql;

-- 9. Get AI Agent Performance
CREATE OR REPLACE FUNCTION get_ai_agent_performance_stats(
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS TABLE (
    agent_id text,
    total_calls bigint,
    total_duration_seconds bigint,
    total_cost_cents bigint,
    appointments_booked bigint
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        retell_agent_id as agent_id,
        COUNT(*) as total_calls,
        SUM(total_duration_seconds) as total_duration_seconds,
        SUM(combined_cost_cents) as total_cost_cents,
        COUNT(*) FILTER (WHERE call_status = 'completed') as appointments_booked
    FROM calls_data
    WHERE (p_start_date IS NULL OR created_at >= p_start_date::timestamptz)
      AND (p_end_date IS NULL OR created_at <= (p_end_date + 1)::timestamptz)
    GROUP BY retell_agent_id;
END;
$$ LANGUAGE plpgsql;

