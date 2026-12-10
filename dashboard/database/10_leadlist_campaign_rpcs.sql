-- =============================================================================
-- Leadlist-scoped campaign RPCs (e.g. leadlist_6_segment_a for {CUSTOMER_TYPE} Segment A).
-- Run after 09_sales_pipeline_rpc.sql. All RPCs filter by leads.leadlist_used.
--
-- DEPLOY: Run this entire file in Supabase SQL Editor to create/update the
-- functions. Required for Campaign detail Call/Email/SMS analytics and charts.
-- =============================================================================

-- Optional: index for fast list-scoped queries
CREATE INDEX IF NOT EXISTS idx_leads_leadlist_used ON leads(leadlist_used);
CREATE INDEX IF NOT EXISTS idx_leads_leadlist_used_created ON leads(leadlist_used, created_at_date);

-- 1. get_campaign_summary_by_leadlist
DROP FUNCTION IF EXISTS get_campaign_summary_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_campaign_summary_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_leads_count bigint;
    v_contacted_count bigint;
    v_appointments bigint;
BEGIN
    IF v_leadlist = '' THEN
        RETURN jsonb_build_object('leads_count', 0, 'contacted_count', 0, 'appointments', 0);
    END IF;

    SELECT
        COUNT(*)::bigint,
        COUNT(*) FILTER (WHERE
            (l.called_or_not = 'yes') OR
            (l.email_sent = true) OR
            (l.messaged_or_not = true) OR
            (COALESCE(l.sms_messages_sent, 0) > 0)
        )::bigint,
        COUNT(*) FILTER (WHERE
            l.appointment_booked_for IS NOT NULL
            OR (l.appointment_booked_for_hubspot_tz IS NOT NULL)
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')
        )::bigint
    INTO v_leads_count, v_contacted_count, v_appointments
    FROM leads l
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date);

    RETURN jsonb_build_object(
        'leads_count', COALESCE(v_leads_count, 0),
        'contacted_count', COALESCE(v_contacted_count, 0),
        'appointments', COALESCE(v_appointments, 0)
    );
END;
$$ LANGUAGE plpgsql STABLE;

-- 2. get_leads_by_leadlist (same shape as get_leads_by_pipeline_stage, filtered by leadlist_used)
DROP FUNCTION IF EXISTS get_leads_by_leadlist(text, int, int, date, date, text);
CREATE OR REPLACE FUNCTION get_leads_by_leadlist(
    p_leadlist text,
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
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500);
    v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
BEGIN
    IF v_leadlist = '' THEN
        RETURN;
    END IF;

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
      SELECT
        replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') AS n,
        CASE
          WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%' AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%replied%' THEN 'replied'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
          ELSE 'contacted'
        END AS disp
    ) AS norm
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
      AND (p_status IS NULL OR p_status = '' OR norm.disp = v_norm_status)
    ORDER BY l.updated_at DESC NULLS LAST, l.created_at DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$$ LANGUAGE plpgsql STABLE;

-- 3. get_leads_count_by_leadlist (for pagination)
DROP FUNCTION IF EXISTS get_leads_count_by_leadlist(text, date, date, text);
CREATE OR REPLACE FUNCTION get_leads_count_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_status text DEFAULT NULL
)
RETURNS bigint AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_norm_status text := replace(replace(lower(trim(COALESCE(p_status, ''))), ' ', ''), '_', '');
    v_count bigint;
BEGIN
    IF v_leadlist = '' THEN
        RETURN 0;
    END IF;

    SELECT COUNT(*)::bigint INTO v_count
    FROM leads l
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
          OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%' AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointmentbooked'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offerrejected'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%replied%' THEN 'replied'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
        ELSE 'contacted'
      END AS disp
    ) AS norm
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
      AND (p_status IS NULL OR p_status = '' OR norm.disp = v_norm_status);
    RETURN COALESCE(v_count, 0);
END;
$$ LANGUAGE plpgsql STABLE;

-- 4. get_call_analytics_by_leadlist (from calls_data JOIN leads)
DROP FUNCTION IF EXISTS get_call_analytics_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_call_analytics_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_start timestamptz;
    v_end timestamptz;
    v_result jsonb;
BEGIN
    IF v_leadlist = '' THEN
        RETURN jsonb_build_object(
            'total_calls', 0, 'total_duration_seconds', 0, 'total_cost_cents', 0,
            'appointments_booked', 0
        );
    END IF;

    IF p_start_date IS NULL THEN
        v_start := (CURRENT_DATE - INTERVAL '30 days')::timestamptz;
    ELSE
        v_start := p_start_date::timestamptz;
    END IF;
    IF p_end_date IS NULL THEN
        v_end := (CURRENT_DATE + INTERVAL '1 day')::timestamptz;
    ELSE
        v_end := (p_end_date + INTERVAL '1 day')::timestamptz;
    END IF;

    SELECT jsonb_build_object(
        'total_calls', COUNT(*)::bigint,
        'total_duration_seconds', COALESCE(SUM(cd.total_duration_seconds), 0)::bigint,
        'total_cost_cents', COALESCE(SUM(
            COALESCE(cd.cost_to_show_in_cents::numeric, cd.actual_cost_in_cents::numeric, cd.combined_cost_cents::numeric, 0)
        ), 0)::bigint,
        'appointments_booked', (
            COUNT(DISTINCT CASE
                WHEN l.appointment_booked_for IS NOT NULL
                     OR l.appointment_booked_for_hubspot_tz IS NOT NULL
                     OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                         AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')
                THEN l.id
            END)
        )::bigint
    ) INTO v_result
    FROM calls_data cd
    INNER JOIN leads l ON l.id = cd.lead_id::uuid
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND cd.created_at >= v_start
      AND cd.created_at < v_end;

    RETURN COALESCE(v_result, jsonb_build_object(
        'total_calls', 0, 'total_duration_seconds', 0, 'total_cost_cents', 0, 'appointments_booked', 0
    ));
END;
$$ LANGUAGE plpgsql STABLE;

-- 5. get_email_analytics_by_leadlist (from leads only)
DROP FUNCTION IF EXISTS get_email_analytics_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_email_analytics_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_result jsonb;
BEGIN
    IF v_leadlist = '' THEN
        RETURN jsonb_build_object(
            'leads_count', 0, 'email_sent_count', 0, 'email_opened_count', 0,
            'email_replied_count', 0
        );
    END IF;

    SELECT jsonb_build_object(
        'leads_count', COUNT(*)::bigint,
        'email_sent_count', COUNT(*) FILTER (WHERE l.email_sent = true)::bigint,
        'email_opened_count', COUNT(*) FILTER (WHERE l.email_opened = true)::bigint,
        'email_replied_count', COUNT(*) FILTER (WHERE l.email_replied_to = true)::bigint
    ) INTO v_result
    FROM leads l
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date);

    RETURN COALESCE(v_result, jsonb_build_object(
        'leads_count', 0, 'email_sent_count', 0, 'email_opened_count', 0, 'email_replied_count', 0
    ));
END;
$$ LANGUAGE plpgsql STABLE;

-- 6. get_sms_analytics_by_leadlist (from leads)
DROP FUNCTION IF EXISTS get_sms_analytics_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_sms_analytics_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_result jsonb;
BEGIN
    IF v_leadlist = '' THEN
        RETURN jsonb_build_object(
            'leads_count', 0, 'messaged_count', 0, 'replied_count', 0
        );
    END IF;

    SELECT jsonb_build_object(
        'leads_count', COUNT(*)::bigint,
        'messaged_count', COUNT(*) FILTER (WHERE l.messaged_or_not = true OR COALESCE(l.sms_messages_sent, 0) > 0)::bigint,
        'replied_count', COUNT(*) FILTER (WHERE l.sms_replied_to_or_not = true)::bigint
    ) INTO v_result
    FROM leads l
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date);

    RETURN COALESCE(v_result, jsonb_build_object(
        'leads_count', 0, 'messaged_count', 0, 'replied_count', 0
    ));
END;
$$ LANGUAGE plpgsql STABLE;

-- 7. Daily breakdown for charts (returns jsonb array)
DROP FUNCTION IF EXISTS get_call_analytics_daily_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_call_analytics_daily_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_start date;
    v_end date;
BEGIN
    IF v_leadlist = '' THEN RETURN '[]'::jsonb; END IF;
    v_start := COALESCE(p_start_date, CURRENT_DATE - INTERVAL '30 days');
    v_end := COALESCE(p_end_date, CURRENT_DATE);

    RETURN (
        SELECT COALESCE(jsonb_agg(
            jsonb_build_object(
                'd', to_char(sub.d, 'YYYY-MM-DD'),
                'calls_count', sub.calls_count,
                'duration_seconds', sub.duration_seconds,
                'cost_cents', sub.cost_cents,
                'appointments', sub.appointments
            ) ORDER BY sub.d
        ), '[]'::jsonb)
        FROM (
            SELECT
                (cd.created_at)::date AS d,
                COUNT(*)::bigint AS calls_count,
                COALESCE(SUM(cd.total_duration_seconds), 0)::bigint AS duration_seconds,
                COALESCE(SUM(COALESCE(cd.cost_to_show_in_cents::numeric, cd.actual_cost_in_cents::numeric, cd.combined_cost_cents::numeric, 0)), 0)::bigint AS cost_cents,
                COUNT(*) FILTER (WHERE
                    LOWER(TRIM(COALESCE(cd.call_status, ''))) IN ('completed', 'booked', 'appointment booked')
                    OR LOWER(TRIM(COALESCE(cd.call_status, ''))) LIKE '%completed%'
                    OR (LOWER(TRIM(COALESCE(cd.call_status, ''))) LIKE '%booked%' AND LOWER(TRIM(COALESCE(cd.call_status, ''))) NOT LIKE '%rejected%')
                )::bigint AS appointments
            FROM calls_data cd
            INNER JOIN leads l ON l.id = cd.lead_id::uuid
            WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
              AND (cd.created_at)::date >= v_start
              AND (cd.created_at)::date <= v_end
            GROUP BY (cd.created_at)::date
        ) sub
    );
END;
$$ LANGUAGE plpgsql STABLE;

DROP FUNCTION IF EXISTS get_email_analytics_daily_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_email_analytics_daily_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_start date;
    v_end date;
BEGIN
    IF v_leadlist = '' THEN RETURN '[]'::jsonb; END IF;
    v_start := COALESCE(p_start_date, CURRENT_DATE - INTERVAL '30 days');
    v_end := COALESCE(p_end_date, CURRENT_DATE);

    RETURN (
        SELECT COALESCE(jsonb_agg(
            jsonb_build_object(
                'd', to_char(sub.created_at_date, 'YYYY-MM-DD'),
                'leads_count', sub.leads_count,
                'sent', sub.sent,
                'opened', sub.opened,
                'replied', sub.replied
            ) ORDER BY sub.created_at_date
        ), '[]'::jsonb)
        FROM (
            SELECT
                COALESCE(l.created_at_date, (l.created_at)::date) AS created_at_date,
                COUNT(*)::bigint AS leads_count,
                COUNT(*) FILTER (WHERE l.email_sent = true)::bigint AS sent,
                COUNT(*) FILTER (WHERE l.email_opened = true)::bigint AS opened,
                COUNT(*) FILTER (WHERE l.email_replied_to = true)::bigint AS replied
            FROM leads l
            WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
              AND COALESCE(l.created_at_date, (l.created_at)::date) >= v_start
              AND COALESCE(l.created_at_date, (l.created_at)::date) <= v_end
            GROUP BY COALESCE(l.created_at_date, (l.created_at)::date)
        ) sub
    );
END;
$$ LANGUAGE plpgsql STABLE;

DROP FUNCTION IF EXISTS get_sms_analytics_daily_by_leadlist(text, date, date);
CREATE OR REPLACE FUNCTION get_sms_analytics_daily_by_leadlist(
    p_leadlist text,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
RETURNS jsonb AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_start date;
    v_end date;
BEGIN
    IF v_leadlist = '' THEN RETURN '[]'::jsonb; END IF;
    v_start := COALESCE(p_start_date, CURRENT_DATE - INTERVAL '30 days');
    v_end := COALESCE(p_end_date, CURRENT_DATE);

    RETURN (
        SELECT COALESCE(jsonb_agg(
            jsonb_build_object(
                'd', to_char(sub.created_at_date, 'YYYY-MM-DD'),
                'messaged', sub.messaged,
                'replied', sub.replied
            ) ORDER BY sub.created_at_date
        ), '[]'::jsonb)
        FROM (
            SELECT
                COALESCE(l.created_at_date, (l.created_at)::date) AS created_at_date,
                COUNT(*) FILTER (WHERE l.messaged_or_not = true OR COALESCE(l.sms_messages_sent, 0) > 0)::bigint AS messaged,
                COUNT(*) FILTER (WHERE l.sms_replied_to_or_not = true)::bigint AS replied
            FROM leads l
            WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
              AND COALESCE(l.created_at_date, (l.created_at)::date) >= v_start
              AND COALESCE(l.created_at_date, (l.created_at)::date) <= v_end
            GROUP BY COALESCE(l.created_at_date, (l.created_at)::date)
        ) sub
    );
END;
$$ LANGUAGE plpgsql STABLE;
