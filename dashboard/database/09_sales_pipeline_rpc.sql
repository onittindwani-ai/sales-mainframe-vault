-- =============================================================================
-- Sales Pipeline: RPCs filter by display status (6 only).
-- Display status derived from messy DB status (comma-separated) by priority:
-- Appointment Booked > Offer Rejected > Replied > Interested > Voicemail > Contacted
-- =============================================================================

-- Drop every overload of get_leads_by_pipeline_stage so only this version exists
DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage(text, int, int, date, date);
DROP FUNCTION IF EXISTS get_leads_by_pipeline_stage(text, int, int);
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
          WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%replied%' THEN 'replied'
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

-- Count of leads for the same filters (for pagination)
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
        WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%replied%' THEN 'replied'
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
