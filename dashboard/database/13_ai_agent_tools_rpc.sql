-- =============================================================================
-- AI Agent Tools: purpose-built RPCs for the AI chatbot (tool-calling agent).
-- Run after 12_ai_query_read_only_rpc.sql. Each function is designed to be
-- invoked as a single "tool" with clear parameters and JSONB/table output.
-- =============================================================================

-- 1. get_appointments_count: total and per-channel appointment counts in date range
DROP FUNCTION IF EXISTS get_appointments_count(date, date);
CREATE OR REPLACE FUNCTION get_appointments_count(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_start_ts timestamptz := p_start_date::timestamptz;
    v_end_ts timestamptz := (p_end_date + INTERVAL '1 day')::timestamptz;
    v_calls_appts bigint;
    v_emails_appts bigint;
    v_sms_appts bigint;
BEGIN
    SELECT COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(call_status, ''))) IN ('completed', 'booked')
        OR LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%completed%'
        OR (LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%booked%' AND LOWER(TRIM(COALESCE(call_status, ''))) NOT LIKE '%rejected%'))::bigint
    INTO v_calls_appts
    FROM calls_data
    WHERE created_at >= v_start_ts AND created_at < v_end_ts;

    SELECT COALESCE(SUM(CASE WHEN email_meetings_booked::text ~ '^[0-9]+$' THEN email_meetings_booked::bigint ELSE 0 END), 0)
    INTO v_emails_appts
    FROM email_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    SELECT COALESCE(SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END), 0)
    INTO v_sms_appts
    FROM sms_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    RETURN jsonb_build_object(
        'total', COALESCE(v_calls_appts, 0) + COALESCE(v_emails_appts, 0) + COALESCE(v_sms_appts, 0),
        'from_calls', COALESCE(v_calls_appts, 0),
        'from_emails', COALESCE(v_emails_appts, 0),
        'from_sms', COALESCE(v_sms_appts, 0)
    );
END;
$$;
COMMENT ON FUNCTION get_appointments_count(date, date) IS 'AI tool: appointment counts in date range, total and by channel (calls, emails, sms).';

-- 2. get_appointments_booked_today: count and optional short list for "any booked today?"
DROP FUNCTION IF EXISTS get_appointments_booked_today();
CREATE OR REPLACE FUNCTION get_appointments_booked_today()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_today date := CURRENT_DATE;
    v_count bigint;
    v_details jsonb;
BEGIN
    SELECT COUNT(*)::bigint INTO v_count
    FROM leads l
    WHERE (COALESCE(l.created_at_date, (l.created_at)::date) = v_today
           OR (l.appointment_booked_for::date = v_today)
           OR (l.appointment_booked_for_hubspot_tz::date = v_today))
      AND (l.appointment_booked_for IS NOT NULL OR l.appointment_booked_for_hubspot_tz IS NOT NULL
           OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
               AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%'));

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'lead_id', l.id::text,
        'contact_name', l.contact_name,
        'company_name', l.company_name
    )), '[]'::jsonb) INTO v_details
    FROM (
        SELECT l.id, l.contact_name, l.company_name
        FROM leads l
        WHERE (l.appointment_booked_for::date = v_today OR l.appointment_booked_for_hubspot_tz::date = v_today
               OR (COALESCE(l.created_at_date, (l.created_at)::date) = v_today
                   AND (l.appointment_booked_for IS NOT NULL OR replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%')))
        LIMIT 20
    ) l;

    RETURN jsonb_build_object('count', COALESCE(v_count, 0), 'details', v_details);
END;
$$;
COMMENT ON FUNCTION get_appointments_booked_today() IS 'AI tool: how many appointments booked today and a short list of leads.';

-- 3. get_new_leads_count: leads created in date range
DROP FUNCTION IF EXISTS get_new_leads_count(date, date);
CREATE OR REPLACE FUNCTION get_new_leads_count(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_count bigint;
BEGIN
    SELECT COUNT(*)::bigint INTO v_count
    FROM leads
    WHERE COALESCE(created_at_date, (created_at)::date) BETWEEN p_start_date AND p_end_date;
    RETURN jsonb_build_object('count', COALESCE(v_count, 0));
END;
$$;
COMMENT ON FUNCTION get_new_leads_count(date, date) IS 'AI tool: count of new leads (created) in date range.';

-- 4. get_leads_count_by_display_stage: funnel counts by the 6 display statuses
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
    v_ab bigint; v_or bigint; v_r bigint; v_i bigint; v_v bigint; v_c bigint;
BEGIN
    WITH lead_disp AS (
        SELECT l.id,
            CASE
                WHEN (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%appointment%booked%'
                    OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                        AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%')) THEN 'appointment booked'
                WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%rejected%' THEN 'offer rejected'
                WHEN replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%replied%' THEN 'replied'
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
        COUNT(*) FILTER (WHERE disp = 'replied'),
        COUNT(*) FILTER (WHERE disp = 'interested'),
        COUNT(*) FILTER (WHERE disp = 'voicemail'),
        COUNT(*) FILTER (WHERE disp = 'contacted')
    INTO v_ab, v_or, v_r, v_i, v_v, v_c
    FROM lead_disp;

    RETURN jsonb_build_array(
        jsonb_build_object('stage', 'appointment booked', 'count', COALESCE(v_ab, 0)),
        jsonb_build_object('stage', 'offer rejected', 'count', COALESCE(v_or, 0)),
        jsonb_build_object('stage', 'replied', 'count', COALESCE(v_r, 0)),
        jsonb_build_object('stage', 'interested', 'count', COALESCE(v_i, 0)),
        jsonb_build_object('stage', 'voicemail', 'count', COALESCE(v_v, 0)),
        jsonb_build_object('stage', 'contacted', 'count', COALESCE(v_c, 0))
    );
END;
$$;
COMMENT ON FUNCTION get_leads_count_by_display_stage(date, date) IS 'AI tool: lead counts by the 6 pipeline display stages in date range.';

-- 5. get_conversations_count: count conversations in range (optional status filter on lead)
DROP FUNCTION IF EXISTS get_conversations_count(date, date, text);
CREATE OR REPLACE FUNCTION get_conversations_count(p_start_date date, p_end_date date, p_status text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_end_ts timestamptz := (p_end_date + INTERVAL '1 day')::timestamptz;
    v_count bigint;
BEGIN
    SELECT COUNT(*)::bigint INTO v_count
    FROM conversations c
    LEFT JOIN leads l ON c.lead::uuid = l.id
    WHERE c.created_at >= p_start_date::timestamptz AND c.created_at < v_end_ts
      AND (p_status IS NULL OR p_status = '' OR replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') = replace(replace(lower(trim(p_status)), ' ', ''), '_', ''));
    RETURN jsonb_build_object('count', COALESCE(v_count, 0));
END;
$$;
COMMENT ON FUNCTION get_conversations_count(date, date, text) IS 'AI tool: count conversations in date range, optional lead status filter.';

-- 6. get_calls_summary: from calls_data (single source of truth)
DROP FUNCTION IF EXISTS get_calls_summary(date, date);
CREATE OR REPLACE FUNCTION get_calls_summary(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_start_ts timestamptz := p_start_date::timestamptz;
    v_end_ts timestamptz := (p_end_date + INTERVAL '1 day')::timestamptz;
BEGIN
    RETURN (
        SELECT jsonb_build_object(
            'total_calls', COUNT(*)::bigint,
            'total_duration_seconds', COALESCE(SUM(total_duration_seconds), 0)::bigint,
            'total_cost_cents', COALESCE(SUM(COALESCE(cost_to_show_in_cents::numeric, actual_cost_in_cents::numeric, combined_cost_cents::numeric, 0)), 0)::bigint,
            'appointments', COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(call_status, ''))) IN ('completed', 'booked')
                OR LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%completed%'
                OR (LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%booked%' AND LOWER(TRIM(COALESCE(call_status, ''))) NOT LIKE '%rejected%'))::bigint
        )
        FROM calls_data
        WHERE created_at >= v_start_ts AND created_at < v_end_ts
    );
END;
$$;
COMMENT ON FUNCTION get_calls_summary(date, date) IS 'AI tool: call volume, duration, cost, and appointments from calls_data in date range.';

-- 7. get_available_leadlists: list of campaign/leadlist identifiers
DROP FUNCTION IF EXISTS get_available_leadlists();
CREATE OR REPLACE FUNCTION get_available_leadlists()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
    RETURN jsonb_build_object('leadlists',
        (SELECT COALESCE(jsonb_agg(leadlist_used ORDER BY leadlist_used), '[]'::jsonb)
         FROM (SELECT DISTINCT trim(leadlist_used) AS leadlist_used FROM leads WHERE trim(COALESCE(leadlist_used, '')) <> '') t));
END;
$$;
COMMENT ON FUNCTION get_available_leadlists() IS 'AI tool: list of distinct leadlist_used (campaign) values for filtering.';

-- 8. get_campaign_efficiency: campaign summary plus conversion rate
DROP FUNCTION IF EXISTS get_campaign_efficiency(text, date, date);
CREATE OR REPLACE FUNCTION get_campaign_efficiency(p_leadlist text, p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_leadlist text := lower(trim(COALESCE(p_leadlist, '')));
    v_leads_count bigint;
    v_contacted_count bigint;
    v_appointments bigint;
    v_rate numeric;
BEGIN
    IF v_leadlist = '' THEN
        RETURN jsonb_build_object('error', 'leadlist required', 'leads_count', 0, 'contacted_count', 0, 'appointments', 0, 'conversion_rate_pct', 0);
    END IF;

    SELECT
        COUNT(*)::bigint,
        COUNT(*) FILTER (WHERE (l.called_or_not = 'yes') OR (l.email_sent = true) OR (l.messaged_or_not = true) OR (COALESCE(l.sms_messages_sent, 0) > 0))::bigint,
        COUNT(*) FILTER (WHERE l.appointment_booked_for IS NOT NULL OR l.appointment_booked_for_hubspot_tz IS NOT NULL
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%'))::bigint
    INTO v_leads_count, v_contacted_count, v_appointments
    FROM leads l
    WHERE lower(trim(COALESCE(l.leadlist_used, ''))) = v_leadlist
      AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date);

    v_rate := CASE WHEN COALESCE(v_contacted_count, 0) > 0 THEN round((v_appointments::numeric / v_contacted_count) * 100, 2) ELSE 0 END;

    RETURN jsonb_build_object(
        'leadlist', p_leadlist,
        'leads_count', COALESCE(v_leads_count, 0),
        'contacted_count', COALESCE(v_contacted_count, 0),
        'appointments', COALESCE(v_appointments, 0),
        'conversion_rate_pct', v_rate
    );
END;
$$;
COMMENT ON FUNCTION get_campaign_efficiency(text, date, date) IS 'AI tool: campaign summary and conversion rate (appointments/contacted).';

-- 9. get_analytics_daily_breakdown: per-day metrics for "what happened each day"
DROP FUNCTION IF EXISTS get_analytics_daily_breakdown(date, date);
CREATE OR REPLACE FUNCTION get_analytics_daily_breakdown(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_result jsonb;
    v_start_ts timestamptz := p_start_date::timestamptz;
    v_end_ts timestamptz := (p_end_date + INTERVAL '1 day')::timestamptz;
BEGIN
    WITH date_series AS (
        SELECT generate_series(p_start_date, p_end_date, '1 day'::interval)::date AS d
    ),
    call_daily AS (
        SELECT (created_at::date) AS dt,
            COUNT(*)::bigint AS cnt,
            COALESCE(SUM(total_duration_seconds), 0)::bigint AS dur,
            COALESCE(SUM(COALESCE(cost_to_show_in_cents::numeric, actual_cost_in_cents::numeric, combined_cost_cents::numeric, 0)), 0)::bigint AS cost,
            COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%completed%' OR LOWER(TRIM(COALESCE(call_status, ''))) LIKE '%booked%')::bigint AS appts
        FROM calls_data
        WHERE created_at >= v_start_ts AND created_at < v_end_ts
        GROUP BY (created_at::date)
    ),
    email_daily AS (
        SELECT created_at_date AS dt,
            COALESCE(SUM(CASE WHEN emails_sent::text ~ '^[0-9]+$' THEN emails_sent::bigint ELSE 0 END), 0) AS sent,
            COALESCE(SUM(CASE WHEN email_meetings_booked::text ~ '^[0-9]+$' THEN email_meetings_booked::bigint ELSE 0 END), 0) AS appts
        FROM email_analytics
        WHERE created_at_date BETWEEN p_start_date AND p_end_date
        GROUP BY created_at_date
    ),
    sms_daily AS (
        SELECT created_at_date AS dt,
            COALESCE(SUM(CASE WHEN messages_sent::text ~ '^[0-9]+$' THEN messages_sent::bigint ELSE 0 END), 0) AS sent,
            COALESCE(SUM(CASE WHEN appointments_booked::text ~ '^[0-9]+$' THEN appointments_booked::bigint ELSE 0 END), 0) AS appts
        FROM sms_analytics
        WHERE created_at_date BETWEEN p_start_date AND p_end_date
        GROUP BY created_at_date
    ),
    leads_daily AS (
        SELECT COALESCE(created_at_date, (created_at)::date) AS dt, COUNT(*)::bigint AS cnt
        FROM leads
        WHERE COALESCE(created_at_date, (created_at)::date) BETWEEN p_start_date AND p_end_date
        GROUP BY COALESCE(created_at_date, (created_at)::date)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'date', ds.d,
        'calls_count', COALESCE(cd.cnt, 0),
        'calls_duration_seconds', COALESCE(cd.dur, 0),
        'calls_cost_cents', COALESCE(cd.cost, 0),
        'calls_appointments', COALESCE(cd.appts, 0),
        'emails_sent', COALESCE(ed.sent, 0),
        'emails_appointments', COALESCE(ed.appts, 0),
        'sms_sent', COALESCE(sd.sent, 0),
        'sms_appointments', COALESCE(sd.appts, 0),
        'new_leads_count', COALESCE(ld.cnt, 0)
    ) ORDER BY ds.d), '[]'::jsonb) INTO v_result
    FROM date_series ds
    LEFT JOIN call_daily cd ON cd.dt = ds.d
    LEFT JOIN email_daily ed ON ed.dt = ds.d
    LEFT JOIN sms_daily sd ON sd.dt = ds.d
    LEFT JOIN leads_daily ld ON ld.dt = ds.d;

    RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION get_analytics_daily_breakdown(date, date) IS 'AI tool: daily breakdown of calls, emails, SMS, appointments, new leads.';

-- 10. get_first_touch_summary: how many leads were first contacted by call vs email vs sms (in range)
DROP FUNCTION IF EXISTS get_first_touch_summary(date, date);
CREATE OR REPLACE FUNCTION get_first_touch_summary(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_call_first bigint;
    v_email_first bigint;
    v_sms_first bigint;
BEGIN
    -- Simplified: count leads in range that have called_or_not / email_sent / messaged_or_not (any first touch)
    SELECT
        COUNT(*) FILTER (WHERE l.called_or_not = 'yes' AND (l.email_sent IS NOT TRUE OR l.email_sent = false) AND (COALESCE(l.sms_messages_sent, 0) = 0))::bigint,
        COUNT(*) FILTER (WHERE l.email_sent = true AND (l.called_or_not IS DISTINCT FROM 'yes') AND (COALESCE(l.sms_messages_sent, 0) = 0))::bigint,
        COUNT(*) FILTER (WHERE COALESCE(l.sms_messages_sent, 0) > 0 AND (l.called_or_not IS DISTINCT FROM 'yes') AND (l.email_sent IS NOT TRUE OR l.email_sent = false))::bigint
    INTO v_call_first, v_email_first, v_sms_first
    FROM leads l
    WHERE COALESCE(l.created_at_date, (l.created_at)::date) BETWEEN p_start_date AND p_end_date;

    RETURN jsonb_build_object(
        'first_touch_by_call', COALESCE(v_call_first, 0),
        'first_touch_by_email', COALESCE(v_email_first, 0),
        'first_touch_by_sms', COALESCE(v_sms_first, 0)
    );
END;
$$;
COMMENT ON FUNCTION get_first_touch_summary(date, date) IS 'AI tool: count of leads first contacted by call vs email vs SMS in date range.';

-- 11. get_lead_search: search leads by name, company, or email (for "find lead X" then get_lead_full_details)
DROP FUNCTION IF EXISTS get_lead_search(text, int);
CREATE OR REPLACE FUNCTION get_lead_search(p_search text, p_limit int DEFAULT 20)
RETURNS TABLE (id text, contact_name text, company_name text, email text, status text)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_search text := '%' || replace(trim(COALESCE(p_search, '')), ' ', '%') || '%';
    v_lim int := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
BEGIN
    IF trim(COALESCE(p_search, '')) = '' THEN
        RETURN;
    END IF;
    RETURN QUERY
    SELECT l.id::text, l.contact_name, l.company_name, l.email, trim(l.status)::text
    FROM leads l
    WHERE (l.contact_name ILIKE v_search OR l.company_name ILIKE v_search OR l.email ILIKE v_search)
    ORDER BY l.updated_at DESC NULLS LAST
    LIMIT v_lim;
END;
$$;
COMMENT ON FUNCTION get_lead_search(text, int) IS 'AI tool: search leads by contact name, company name, or email; returns id for get_lead_full_details.';

-- 12. get_email_sms_rates: open rate, reply rate for emails and SMS in date range
DROP FUNCTION IF EXISTS get_email_sms_rates(date, date);
CREATE OR REPLACE FUNCTION get_email_sms_rates(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_emails_sent bigint;
    v_emails_opened bigint;
    v_emails_replied bigint;
    v_sms_sent bigint;
    v_sms_replied bigint;
    v_email_open_pct numeric;
    v_email_reply_pct numeric;
    v_sms_reply_pct numeric;
BEGIN
    SELECT
        COALESCE(SUM(CASE WHEN emails_sent::text ~ '^[0-9]+$' THEN emails_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN opened::text ~ '^[0-9]+$' THEN opened::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN replied::text ~ '^[0-9]+$' THEN replied::bigint ELSE 0 END), 0)
    INTO v_emails_sent, v_emails_opened, v_emails_replied
    FROM email_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    SELECT
        COALESCE(SUM(CASE WHEN messages_sent::text ~ '^[0-9]+$' THEN messages_sent::bigint ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN messages_replied_to::text ~ '^[0-9]+$' THEN messages_replied_to::bigint ELSE 0 END), 0)
    INTO v_sms_sent, v_sms_replied
    FROM sms_analytics
    WHERE created_at_date BETWEEN p_start_date AND p_end_date;

    v_email_open_pct := CASE WHEN v_emails_sent > 0 THEN round((v_emails_opened::numeric / v_emails_sent) * 100, 2) ELSE 0 END;
    v_email_reply_pct := CASE WHEN v_emails_sent > 0 THEN round((v_emails_replied::numeric / v_emails_sent) * 100, 2) ELSE 0 END;
    v_sms_reply_pct := CASE WHEN v_sms_sent > 0 THEN round((v_sms_replied::numeric / v_sms_sent) * 100, 2) ELSE 0 END;

    RETURN jsonb_build_object(
        'emails', jsonb_build_object('sent', v_emails_sent, 'opened', v_emails_opened, 'replied', v_emails_replied,
            'open_rate_pct', v_email_open_pct, 'reply_rate_pct', v_email_reply_pct),
        'sms', jsonb_build_object('sent', v_sms_sent, 'replied', v_sms_replied, 'reply_rate_pct', v_sms_reply_pct)
    );
END;
$$;
COMMENT ON FUNCTION get_email_sms_rates(date, date) IS 'AI tool: email open/reply rates and SMS reply rate in date range.';

-- 13. get_recent_appointments: list of recent appointments with lead info (for "who got booked recently")
DROP FUNCTION IF EXISTS get_recent_appointments(int, date, date);
CREATE OR REPLACE FUNCTION get_recent_appointments(p_limit int DEFAULT 20, p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_lim int := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
    v_result jsonb;
BEGIN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'lead_id', l.id::text,
        'contact_name', l.contact_name,
        'company_name', l.company_name,
        'status', trim(l.status),
        'appointment_booked_for', l.appointment_booked_for,
        'appointment_booked_for_hubspot_tz', l.appointment_booked_for_hubspot_tz,
        'updated_at', l.updated_at
    )), '[]'::jsonb) INTO v_result
    FROM (
        SELECT l.id, l.contact_name, l.company_name, l.status, l.appointment_booked_for, l.appointment_booked_for_hubspot_tz, l.updated_at
        FROM leads l
        WHERE (l.appointment_booked_for IS NOT NULL OR l.appointment_booked_for_hubspot_tz IS NOT NULL
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%'))
          AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
          AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
        ORDER BY l.updated_at DESC NULLS LAST
        LIMIT v_lim
    ) l;
    RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION get_recent_appointments(int, date, date) IS 'AI tool: list of recent appointments with lead info.';

-- 14. get_daily_appointments: appointments count per day (for trends)
DROP FUNCTION IF EXISTS get_daily_appointments(date, date);
CREATE OR REPLACE FUNCTION get_daily_appointments(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_result jsonb;
BEGIN
    WITH appt_days AS (
        SELECT COALESCE(l.created_at_date, (l.created_at)::date) AS d,
               COUNT(*)::bigint AS cnt
        FROM leads l
        WHERE (l.appointment_booked_for IS NOT NULL OR l.appointment_booked_for_hubspot_tz IS NOT NULL
            OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%'))
          AND COALESCE(l.created_at_date, (l.created_at)::date) BETWEEN p_start_date AND p_end_date
        GROUP BY COALESCE(l.created_at_date, (l.created_at)::date)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('date', d, 'appointments_count', cnt) ORDER BY d), '[]'::jsonb) INTO v_result
    FROM appt_days;
    RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION get_daily_appointments(date, date) IS 'AI tool: appointments count per day in date range.';

-- 15. get_top_campaigns_by_appointments: which campaigns have the most appointments in range
DROP FUNCTION IF EXISTS get_top_campaigns_by_appointments(int, date, date);
CREATE OR REPLACE FUNCTION get_top_campaigns_by_appointments(p_limit int DEFAULT 10, p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_lim int := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50);
    v_result jsonb;
BEGIN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('leadlist', leadlist_used, 'appointments', cnt) ORDER BY cnt DESC), '[]'::jsonb) INTO v_result
    FROM (
        SELECT trim(l.leadlist_used) AS leadlist_used,
               COUNT(*)::bigint AS cnt
        FROM leads l
        WHERE trim(COALESCE(l.leadlist_used, '')) <> ''
          AND (l.appointment_booked_for IS NOT NULL OR l.appointment_booked_for_hubspot_tz IS NOT NULL
              OR (replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') LIKE '%booked%'
                  AND replace(replace(lower(trim(COALESCE(l.status, ''))), ' ', ''), '_', '') NOT LIKE '%rejected%'))
          AND (p_start_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) >= p_start_date)
          AND (p_end_date IS NULL OR COALESCE(l.created_at_date, (l.created_at)::date) <= p_end_date)
        GROUP BY trim(l.leadlist_used)
        ORDER BY cnt DESC
        LIMIT v_lim
    ) sub;
    RETURN COALESCE(v_result, '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION get_top_campaigns_by_appointments(int, date, date) IS 'AI tool: campaigns ranked by appointment count in date range.';

-- 16. get_contacts_reached_today: how many leads were contacted today (call/email/sms)
DROP FUNCTION IF EXISTS get_contacts_reached_today();
CREATE OR REPLACE FUNCTION get_contacts_reached_today()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    v_today date := CURRENT_DATE;
    v_calls bigint;
    v_emails bigint;
    v_sms bigint;
    v_any bigint;
BEGIN
    SELECT COUNT(*)::bigint INTO v_calls
    FROM calls_data
    WHERE created_at::date = v_today;

    SELECT COUNT(*)::bigint INTO v_emails
    FROM email_analytics
    WHERE created_at_date = v_today;

    SELECT COUNT(*)::bigint INTO v_sms
    FROM sms_analytics
    WHERE created_at_date = v_today;

    SELECT COUNT(DISTINCT lead_id)::bigint INTO v_any
    FROM calls_data
    WHERE created_at::date = v_today;

    RETURN jsonb_build_object(
        'date', v_today,
        'calls_count', COALESCE(v_calls, 0),
        'emails_activity_count', COALESCE(v_emails, 0),
        'sms_activity_count', COALESCE(v_sms, 0),
        'leads_contacted_by_call', COALESCE(v_any, 0)
    );
END;
$$;
COMMENT ON FUNCTION get_contacts_reached_today() IS 'AI tool: how many calls/emails/SMS and distinct leads contacted today.';
