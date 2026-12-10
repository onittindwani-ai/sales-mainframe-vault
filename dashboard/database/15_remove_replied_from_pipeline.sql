-- =============================================================================
-- Remove "Replied" from pipeline: 5 display stages only.
-- Run after 14. Leads with status containing "replied" are now counted as contacted.
-- =============================================================================

-- 1. get_leads_by_pipeline_stage (same as 09 but no 'replied' branch -> contacted)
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
      SELECT
        replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') AS n,
        CASE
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

-- 2. get_leads_count_for_pipeline (5 stages)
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

-- 3. get_leads_count_by_display_stage (5 stages; replied merged into contacted)
DROP FUNCTION IF EXISTS get_leads_count_by_display_stage(date, date);
CREATE OR REPLACE FUNCTION get_leads_count_by_display_stage(p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_start date := COALESCE(p_start_date, (CURRENT_DATE - INTERVAL '30 days')::date);
    v_end date := COALESCE(p_end_date, CURRENT_DATE);
    v_ab bigint; v_or bigint; v_i bigint; v_v bigint; v_c bigint;
BEGIN
    WITH lead_disp AS (
        SELECT l.id,
            CASE
                WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
                    OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                        AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointment booked'
                WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offer rejected'
                WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%interested%' THEN 'interested'
                WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%voicemail%' THEN 'voicemail'
                ELSE 'contacted'
            END AS disp
        FROM leads l
        WHERE COALESCE(l.created_at_date, (l.created_at)::date) BETWEEN v_start AND v_end
    )
    SELECT
        COUNT(*) FILTER (WHERE disp = 'appointment booked'),
        COUNT(*) FILTER (WHERE disp = 'offer rejected'),
        COUNT(*) FILTER (WHERE disp = 'interested'),
        COUNT(*) FILTER (WHERE disp = 'voicemail'),
        COUNT(*) FILTER (WHERE disp = 'contacted')
    INTO v_ab, v_or, v_i, v_v, v_c
    FROM lead_disp;

    RETURN jsonb_build_array(
        jsonb_build_object('stage', 'appointment booked', 'count', COALESCE(v_ab, 0)),
        jsonb_build_object('stage', 'offer rejected', 'count', COALESCE(v_or, 0)),
        jsonb_build_object('stage', 'interested', 'count', COALESCE(v_i, 0)),
        jsonb_build_object('stage', 'voicemail', 'count', COALESCE(v_v, 0)),
        jsonb_build_object('stage', 'contacted', 'count', COALESCE(v_c, 0))
    );
END;
$$;
COMMENT ON FUNCTION get_leads_count_by_display_stage(date, date) IS 'AI tool: lead counts by 5 pipeline display stages (replied removed; those leads count as contacted).';

-- 4. get_leads_by_leadlist (10): remove replied branch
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

-- 5. get_leads_count_by_leadlist (10): remove replied branch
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
