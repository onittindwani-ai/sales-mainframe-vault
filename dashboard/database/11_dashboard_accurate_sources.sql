-- Dashboard: use same accurate sources as Analytics tab
-- 1) get_dashboard_summary_stats: add call cost & duration from calls_data (single source of truth)
-- 2) get_hot_leads_analytics: restore date params so dashboard can filter by range; return id as text

-- 1. Dashboard summary: keep email/sms from analytics tables; get call totals AND cost/duration from calls_data
DROP FUNCTION IF EXISTS get_dashboard_summary_stats(date, date);
CREATE OR REPLACE FUNCTION get_dashboard_summary_stats(p_start_date date, p_end_date date)
RETURNS jsonb AS $$
DECLARE
    v_calls_total bigint;
    v_calls_appointments bigint;
    v_calls_cost_cents bigint;
    v_calls_duration_seconds bigint;
    v_emails_total bigint;
    v_emails_appointments bigint;
    v_sms_total bigint;
    v_sms_appointments bigint;
    v_total_leads bigint;
    v_start_ts timestamptz;
    v_end_ts timestamptz;
BEGIN
    v_start_ts := p_start_date::timestamptz;
    v_end_ts := (p_end_date + INTERVAL '1 day')::timestamptz;

    -- Calls: use calls_data for count, cost, duration. Appointments = only completed/booked calls (never "interested").
    SELECT
        COUNT(*)::bigint,
        COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(call_status, ''))) IN ('completed', 'booked')
            OR LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%completed%'
            OR (LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%booked%' AND LOWER(TRIM(COALESCE(call_status, ''))) NOT LIKE '%rejected%'))::bigint,
        COALESCE(SUM(
            COALESCE(cost_to_show_in_cents::numeric, actual_cost_in_cents::numeric, combined_cost_cents::numeric, 0)
        ), 0)::bigint,
        COALESCE(SUM(total_duration_seconds), 0)::bigint
    INTO v_calls_total, v_calls_appointments, v_calls_cost_cents, v_calls_duration_seconds
    FROM calls_data
    WHERE created_at >= v_start_ts AND created_at < v_end_ts;

    -- Emails: email_analytics. Appointments = email_meetings_booked only (never "interested").
    SELECT
        COALESCE(SUM(CASE WHEN emails_sent::text ~ '^[0-9]+$' THEN emails_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN email_meetings_booked::text ~ '^[0-9]+$' THEN email_meetings_booked::bigint ELSE 0 END), 0)
    INTO v_emails_total, v_emails_appointments
    FROM email_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    -- SMS: sms_analytics. Appointments = appointments_booked only (never "interested").
    SELECT
        COALESCE(SUM(CASE WHEN messages_sent::text ~ '^[0-9]+$' THEN messages_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END), 0)
    INTO v_sms_total, v_sms_appointments
    FROM sms_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    -- Total leads in range
    SELECT COUNT(*) INTO v_total_leads
    FROM leads
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    RETURN jsonb_build_object(
        'calls', jsonb_build_object(
            'total', v_calls_total,
            'appointments', v_calls_appointments,
            'cost_cents', v_calls_cost_cents,
            'duration_seconds', v_calls_duration_seconds
        ),
        'emails', jsonb_build_object('total', v_emails_total, 'appointments', v_emails_appointments),
        'sms', jsonb_build_object('total', v_sms_total, 'appointments', v_sms_appointments),
        'total_leads', v_total_leads
    );
END;
$$ LANGUAGE plpgsql STABLE;

-- 2. Hot leads: accept date range and return id as text (matches dashboard call)
DROP FUNCTION IF EXISTS get_hot_leads_analytics(int, date, date);
DROP FUNCTION IF EXISTS get_hot_leads_analytics(int);
CREATE OR REPLACE FUNCTION get_hot_leads_analytics(
    p_limit int DEFAULT 10,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL
)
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
        l.id::text,
        l.contact_name,
        l.company_name,
        l.status,
        (
            (CASE WHEN l.email_opened THEN 1 ELSE 0 END) +
            (CASE WHEN l.email_replied_to THEN 2 ELSE 0 END) +
            (CASE WHEN l.sms_replied_to_or_not THEN 2 ELSE 0 END) +
            (CASE WHEN l.called_or_not = 'yes' OR l.called_or_not = true THEN 1 ELSE 0 END)
        )::int AS engagement_score
    FROM leads l
    WHERE (l.email_opened OR l.email_replied_to OR l.sms_replied_to_or_not OR l.called_or_not = 'yes' OR l.called_or_not = true)
      AND (p_start_date IS NULL OR l.created_at_date >= p_start_date)
      AND (p_end_date IS NULL OR l.created_at_date <= p_end_date)
    ORDER BY engagement_score DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql STABLE;
