-- database/06_comprehensive_analytics.sql

-- 1. Comprehensive Analytics Data (returns JSON with everything)
DROP FUNCTION IF EXISTS get_all_analytics_data;
CREATE OR REPLACE FUNCTION get_all_analytics_data(p_start_date date DEFAULT NULL, p_end_date date DEFAULT NULL)
RETURNS jsonb AS $$
DECLARE
    result jsonb;
    v_start timestamptz;
    v_end timestamptz;
BEGIN
    -- Handle defaults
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
        'calls', (SELECT jsonb_build_object(
            'sent', COALESCE(SUM(calls_sent), 0),
            'picked_up', COALESCE(SUM(calls_picked_up), 0),
            'voicemails', COALESCE(SUM(voicemails), 0),
            'interested', COALESCE(SUM(interested), 0),
            'appointments', COALESCE(SUM(appointments_booked), 0),
            'cost_cents', COALESCE(SUM("cost in cents"), 0),
            'duration_mins', COALESCE(SUM("duration in minutes"), 0)
        ) FROM call_analytics WHERE created_at >= v_start AND created_at < v_end),
        
        'emails', (SELECT jsonb_build_object(
            'sent', COALESCE(SUM(emails_sent), 0),
            'opened', COALESCE(SUM(opened), 0),
            'replied', COALESCE(SUM(replied), 0),
            'bounced', COALESCE(SUM(emails_bounced), 0),
            'clicks', COALESCE(SUM(total_clicks_count), 0),
            'appointments', COALESCE(SUM(email_meetings_booked), 0)
        ) FROM email_analytics WHERE created_at >= v_start AND created_at < v_end),
        
        'sms', (SELECT jsonb_build_object(
            'sent', COALESCE(SUM(messages_sent), 0),
            'replied', COALESCE(SUM(messages_replied_to), 0),
            'interested', COALESCE(SUM(interested), 0),
            'appointments', COALESCE(SUM(appointments_booked), 0)
        ) FROM sms_analytics WHERE created_at >= v_start AND created_at < v_end),
        
        'pipeline', (SELECT COALESCE(jsonb_agg(jsonb_build_object('stage', status, 'count', count)), '[]'::jsonb)
            FROM (SELECT status, COUNT(*) as count FROM leads WHERE created_at >= v_start AND created_at < v_end GROUP BY status) s),
            
        'regions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('region', state, 'total_leads', count, 'appointments', appts)), '[]'::jsonb)
            FROM (
                SELECT COALESCE(state, 'Unknown') as state, COUNT(*) as count, COUNT(*) FILTER (WHERE status = 'booked') as appts 
                FROM leads 
                WHERE created_at >= v_start AND created_at < v_end 
                GROUP BY COALESCE(state, 'Unknown') 
                ORDER BY count DESC LIMIT 10
            ) r),
            
        'agents', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'agent_id', retell_agent_id, 
            'total_calls', total_calls, 
            'total_duration_seconds', total_duration_seconds, 
            'total_cost_cents', total_cost_cents, 
            'appointments_booked', appointments_booked
        )), '[]'::jsonb)
            FROM (
                SELECT 
                    retell_agent_id,
                    COUNT(*) as total_calls,
                    SUM(total_duration_seconds) as total_duration_seconds,
                    SUM(combined_cost_cents) as total_cost_cents,
                    COUNT(*) FILTER (WHERE call_status = 'completed') as appointments_booked
                FROM calls_data
                WHERE created_at >= v_start AND created_at < v_end
                GROUP BY retell_agent_id
            ) a)
    ) INTO result;
    
    RETURN result;
END;
$$ LANGUAGE plpgsql;

-- 2. Get Detailed Lead Info
DROP FUNCTION IF EXISTS get_lead_full_details;
CREATE OR REPLACE FUNCTION get_lead_full_details(p_lead_id text)
RETURNS jsonb AS $$
DECLARE
    v_lead jsonb;
    v_conversations jsonb;
    v_calls jsonb;
    v_followups jsonb;
    v_sms_queue jsonb;
BEGIN
    IF p_lead_id IS NULL OR length(trim(p_lead_id)) = 0 THEN
        RETURN jsonb_build_object(
            'lead', NULL,
            'conversations', '[]'::jsonb,
            'calls', '[]'::jsonb,
            'followups', '[]'::jsonb,
            'sms_queue', '[]'::jsonb
        );
    END IF;

    SELECT to_jsonb(l.*) INTO v_lead FROM leads l WHERE l.id::text = p_lead_id;
    
    IF v_lead IS NULL THEN
        RETURN jsonb_build_object(
            'lead', NULL,
            'conversations', '[]'::jsonb,
            'calls', '[]'::jsonb,
            'followups', '[]'::jsonb,
            'sms_queue', '[]'::jsonb
        );
    END IF;

    SELECT jsonb_agg(to_jsonb(c.*) ORDER BY c.created_at DESC) INTO v_conversations
    FROM conversations c WHERE c.lead::text = p_lead_id;
    
    SELECT jsonb_agg(to_jsonb(cd.*) ORDER BY cd.created_at DESC) INTO v_calls
    FROM calls_data cd WHERE cd.lead_id::text = p_lead_id;
    
    SELECT jsonb_agg(to_jsonb(f.*) ORDER BY f.scheduled_at_utc DESC) INTO v_followups
    FROM followup_steps f WHERE f.lead_id::text = p_lead_id;
    
    SELECT jsonb_agg(to_jsonb(sq.*) ORDER BY sq.created_at DESC) INTO v_sms_queue
    FROM sms_queue sq WHERE sq.lead_id::text = p_lead_id;
    
    RETURN jsonb_build_object(
        'lead', v_lead,
        'conversations', COALESCE(v_conversations, '[]'::jsonb),
        'calls', COALESCE(v_calls, '[]'::jsonb),
        'followups', COALESCE(v_followups, '[]'::jsonb),
        'sms_queue', COALESCE(v_sms_queue, '[]'::jsonb)
    );
END;
$$ LANGUAGE plpgsql;
