-- 02_functions.sql
-- Every function the application calls through supabase.rpc(), with the same
-- name, parameter names and return shape the TypeScript expects. Rebuilt from
-- the call sites, so the bodies are inferred behaviour. Safe to run again.
--
-- RETURNS TABLE / SETOF  -> the client receives an array of rows
-- RETURNS jsonb / uuid / text / integer / boolean -> the client receives one value

-- ============================================================================
-- Main outreach cadence
-- ============================================================================

-- Atomically claims due leads. Concurrent callers skip rows already claimed.
CREATE OR REPLACE FUNCTION mql_lock_and_get_leads(p_limit integer DEFAULT 10)
RETURNS SETOF leads LANGUAGE sql AS $$
  WITH due AS (
    SELECT id FROM leads
    WHERE outreach_status = 'active'
      AND outreach_lock = false
      AND outreach_paused = false
      AND next_outreach_at <= now()
      AND "mqlLeadNewOrExisting" IN ('new', 'existing')
      AND "type of lead" IS DISTINCT FROM 'closedLostHubspotList'
    ORDER BY next_outreach_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE leads l SET outreach_lock = true
  FROM due WHERE l.id = due.id
  RETURNING l.*;
$$;

CREATE OR REPLACE FUNCTION mql_advance_lead_outreach(
  p_lead_id uuid,
  p_current_step text,
  p_next_outreach_json text,
  p_next_outreach_at timestamptz,
  p_server_status text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    mql_current_step   = p_current_step,
    next_outreach_json = p_next_outreach_json,
    next_outreach_at   = p_next_outreach_at,
    mql_server_status  = COALESCE(p_server_status, mql_server_status),
    last_outreach_at   = now(),
    mql_last_error     = NULL,
    outreach_lock      = false
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_release_lead_lock(p_lead_id uuid, p_error_message text DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET outreach_lock = false, mql_last_error = COALESCE(p_error_message, mql_last_error)
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_complete_lead_outreach(p_lead_id uuid, p_final_step text)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    outreach_status  = 'completed',
    mql_current_step = p_final_step,
    mql_completed_at = now(),
    last_outreach_at = now(),
    outreach_lock    = false
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_update_lead_after_sms(p_lead_id uuid, p_message_content text, p_from_number text)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    last_sms_sent     = now(),
    sms_messages_sent = concat_ws(E'\n', sms_messages_sent,
                          '[' || now()::text || '] ' || COALESCE(p_from_number, '') || ': ' || p_message_content)
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_update_lead_after_email(
  p_lead_id uuid,
  p_campaign_id text,
  p_instantly_lead_id text,
  p_eaccount text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    instantly_campaign_id = p_campaign_id,
    instantly_lead_id     = p_instantly_lead_id,
    email_eaccount        = COALESCE(p_eaccount, email_eaccount),
    last_outreach_at      = now()
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_update_lead_after_sms_reply(p_lead_id uuid, p_inbound_message text, p_ai_reply text)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    sms_replied_to_or_not        = true,
    last_sms_reply_received_text = p_inbound_message,
    last_message_replied_to      = p_inbound_message
  WHERE id = p_lead_id;
$$;

-- The caller increments replied_to_emails_count itself, so this does not.
CREATE OR REPLACE FUNCTION mql_update_lead_after_email_reply(p_lead_id uuid, p_inbound_message text)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET email_replied_to = true, last_reply_from_lead = p_inbound_message
  WHERE id = p_lead_id;
$$;

-- Called with p_lead_id in one place and lead_id in another, so both are accepted.
CREATE OR REPLACE FUNCTION increment_lead_processing(p_lead_id uuid DEFAULT NULL, lead_id uuid DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET processing_count = processing_count + 1
  WHERE id = COALESCE($1, $2);
$$;

CREATE OR REPLACE FUNCTION emergency_pause_leads()
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  UPDATE leads SET outreach_paused = true, outreach_paused_at = now()
  WHERE outreach_paused = false;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('paused_count', n);
END;
$$;

CREATE OR REPLACE FUNCTION emergency_resume_leads(p_paused_before timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  UPDATE leads SET outreach_paused = false, outreach_paused_at = NULL
  WHERE outreach_paused = true
    AND (p_paused_before IS NULL OR outreach_paused_at < p_paused_before);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('resumed_count', n);
END;
$$;

-- ============================================================================
-- Lead lists, detail and dashboard
-- ============================================================================

-- p_lead_type: 'mql' (new or existing), 'cold' (no new or existing marker), NULL for all.
CREATE OR REPLACE FUNCTION mql_lead_matches_type(p_lead leads, p_lead_type text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_lead_type IS NULL OR p_lead_type IN ('', 'all') THEN true
    WHEN p_lead_type = 'mql'  THEN p_lead."mqlLeadNewOrExisting" IS NOT NULL
    WHEN p_lead_type = 'cold' THEN p_lead."mqlLeadNewOrExisting" IS NULL
    ELSE p_lead_type IN (p_lead.lead_type, p_lead.lead_campaign_type, p_lead."mqlLeadNewOrExisting")
  END;
$$;

CREATE OR REPLACE FUNCTION mql_get_leads_paginated(
  p_page integer DEFAULT 1,
  p_limit integer DEFAULT 25,
  p_status text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_lead_type text DEFAULT NULL
) RETURNS TABLE (
  id uuid, contact_name text, email text, phone text, company_name text, location text,
  outreach_status text, mql_current_step text, mql_server_status text,
  next_outreach_at timestamptz, last_outreach_at timestamptz, mql_completed_at timestamptz,
  leadlist_used text, hubspot_contact_url text, created_at timestamptz, total_count bigint
) LANGUAGE sql STABLE AS $$
  SELECT l.id, l.contact_name, l.email, l.phone, l.company_name, l.location,
         l.outreach_status, l.mql_current_step, l.mql_server_status,
         l.next_outreach_at, l.last_outreach_at, l.mql_completed_at,
         l.leadlist_used, l.hubspot_contact_url, l.created_at,
         count(*) OVER ()
  FROM leads l
  WHERE (p_status IS NULL OR l.outreach_status = p_status)
    AND (p_date_from IS NULL OR l.created_at >= p_date_from)
    AND (p_date_to IS NULL OR l.created_at <= p_date_to)
    AND (p_search IS NULL OR concat_ws(' ', l.contact_name, l.email, l.phone, l.company_name) ILIKE '%' || p_search || '%')
    AND mql_lead_matches_type(l, p_lead_type)
  ORDER BY l.created_at DESC, l.id
  LIMIT p_limit OFFSET GREATEST(p_page - 1, 0) * p_limit;
$$;

CREATE OR REPLACE FUNCTION mql_get_lead_detail(p_lead_id uuid)
RETURNS SETOF leads LANGUAGE sql STABLE AS $$
  SELECT * FROM leads WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION mql_get_dashboard_stats(p_lead_type text DEFAULT NULL)
RETURNS TABLE (
  active_leads bigint, completed_leads bigint, calls_sent_today bigint, sms_sent_today bigint,
  emails_sent_today bigint, replies_received bigint, errors_today bigint, total_sent_today bigint
) LANGUAGE sql STABLE AS $$
  WITH l AS (
    SELECT * FROM leads x WHERE mql_lead_matches_type(x, p_lead_type)
  ), g AS (
    SELECT o.action_type, o.status FROM mql_outreach_logs o
    WHERE o.triggered_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      AND (p_lead_type IS NULL OR p_lead_type IN ('', 'all') OR o.lead_id IN (SELECT id FROM l))
  )
  SELECT
    (SELECT count(*) FROM l WHERE l.outreach_status = 'active'),
    (SELECT count(*) FROM l WHERE l.outreach_status = 'completed'),
    (SELECT count(*) FROM g WHERE g.action_type = 'call'  AND g.status = 'sent'),
    (SELECT count(*) FROM g WHERE g.action_type = 'sms'   AND g.status = 'sent'),
    (SELECT count(*) FROM g WHERE g.action_type = 'email' AND g.status = 'sent'),
    (SELECT count(*) FROM l WHERE l.sms_replied_to_or_not OR l.email_replied_to OR l.cold_sms_replied),
    (SELECT count(*) FROM g WHERE g.status = 'failed'),
    (SELECT count(*) FROM g WHERE g.status = 'sent');
$$;

-- ============================================================================
-- Outreach logs
-- ============================================================================

CREATE OR REPLACE FUNCTION mql_log_outreach_attempt(
  p_lead_id uuid,
  p_action_type text,
  p_sequence_step text,
  p_status text,
  p_lead_phone text,
  p_lead_email text,
  p_lead_name text,
  p_ultravox_call_id text DEFAULT NULL,
  p_telnyx_message_id text DEFAULT NULL,
  p_instantly_lead_id text DEFAULT NULL,
  p_raw_response jsonb DEFAULT NULL,
  p_error_message text DEFAULT NULL
) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO mql_outreach_logs (
    lead_id, action_type, sequence_step, status, lead_phone, lead_email, lead_name,
    ultravox_call_id, telnyx_message_id, instantly_lead_id, raw_response, error_message)
  VALUES (
    p_lead_id, p_action_type, p_sequence_step, p_status, p_lead_phone, p_lead_email, p_lead_name,
    p_ultravox_call_id, p_telnyx_message_id, p_instantly_lead_id, p_raw_response, p_error_message)
  RETURNING id;
$$;

CREATE OR REPLACE FUNCTION mql_get_logs_paginated(
  p_page integer DEFAULT 1,
  p_limit integer DEFAULT 25,
  p_lead_id uuid DEFAULT NULL,
  p_action_type text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL,
  p_search text DEFAULT NULL
) RETURNS TABLE (
  id uuid, lead_id uuid, lead_phone text, lead_email text, lead_name text, action_type text,
  sequence_step text, status text, ultravox_call_id text, telnyx_message_id text,
  instantly_lead_id text, error_message text, triggered_at timestamptz, total_count bigint
) LANGUAGE sql STABLE AS $$
  SELECT o.id, o.lead_id, o.lead_phone, o.lead_email, o.lead_name, o.action_type,
         o.sequence_step, o.status, o.ultravox_call_id, o.telnyx_message_id,
         o.instantly_lead_id, o.error_message, o.triggered_at, count(*) OVER ()
  FROM mql_outreach_logs o
  WHERE (p_lead_id IS NULL OR o.lead_id = p_lead_id)
    AND (p_action_type IS NULL OR o.action_type = p_action_type)
    AND (p_status IS NULL OR o.status = p_status)
    AND (p_date_from IS NULL OR o.triggered_at >= p_date_from)
    AND (p_date_to IS NULL OR o.triggered_at <= p_date_to)
    AND (p_search IS NULL OR concat_ws(' ', o.lead_name, o.lead_email, o.lead_phone, o.sequence_step) ILIKE '%' || p_search || '%')
  ORDER BY o.triggered_at DESC, o.id
  LIMIT p_limit OFFSET GREATEST(p_page - 1, 0) * p_limit;
$$;

CREATE OR REPLACE FUNCTION mql_get_lead_logs(p_lead_id uuid, p_limit integer DEFAULT 50)
RETURNS SETOF mql_outreach_logs LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_outreach_logs WHERE lead_id = p_lead_id ORDER BY triggered_at DESC LIMIT p_limit;
$$;

-- Moves old outreach logs to the archive table and returns how many moved.
CREATE OR REPLACE FUNCTION mql_archive_old_logs(p_days_old integer DEFAULT 90)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  WITH moved AS (
    DELETE FROM mql_outreach_logs
    WHERE triggered_at < now() - make_interval(days => p_days_old)
    RETURNING *
  )
  INSERT INTO mql_outreach_logs_archive SELECT moved.*, now() FROM moved;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION mql_log_email_event(
  p_lead_id uuid,
  p_event_type text,
  p_email_subject text DEFAULT NULL,
  p_email_body text DEFAULT NULL,
  p_instantly_lead_id text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_email_events (lead_id, event_type, email_subject, email_body, instantly_lead_id)
  VALUES (p_lead_id, p_event_type, p_email_subject, p_email_body, p_instantly_lead_id);
$$;

-- ============================================================================
-- Templates, cadence and prompts
-- ============================================================================

CREATE OR REPLACE FUNCTION mql_get_sms_sequences()
RETURNS SETOF mql_sms_sequences LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_sms_sequences ORDER BY sequence_key;
$$;

CREATE OR REPLACE FUNCTION mql_get_email_sequences()
RETURNS SETOF mql_email_sequences LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_email_sequences ORDER BY sequence_key;
$$;

CREATE OR REPLACE FUNCTION mql_update_sms_sequence(
  p_sequence_key text,
  p_message_template text,
  p_is_active boolean DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_sms_sequences AS s (sequence_key, message_template, is_active, notes)
  VALUES (p_sequence_key, p_message_template, COALESCE(p_is_active, true), p_notes)
  ON CONFLICT (sequence_key) DO UPDATE SET
    message_template = p_message_template,
    is_active        = COALESCE(p_is_active, s.is_active),
    notes            = COALESCE(p_notes, s.notes);
$$;

CREATE OR REPLACE FUNCTION mql_update_email_sequence(
  p_sequence_key text,
  p_instantly_campaign_id text,
  p_campaign_name text DEFAULT NULL,
  p_is_active boolean DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_lead_type text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_email_sequences AS s (sequence_key, instantly_campaign_id, campaign_name, is_active, notes, lead_type)
  VALUES (p_sequence_key, p_instantly_campaign_id, p_campaign_name, COALESCE(p_is_active, true), p_notes, p_lead_type)
  ON CONFLICT (sequence_key) DO UPDATE SET
    instantly_campaign_id = p_instantly_campaign_id,
    campaign_name         = COALESCE(p_campaign_name, s.campaign_name),
    is_active             = COALESCE(p_is_active, s.is_active),
    notes                 = COALESCE(p_notes, s.notes),
    lead_type             = COALESCE(p_lead_type, s.lead_type);
$$;

CREATE OR REPLACE FUNCTION mql_get_email_campaign_by_lead_type(p_lead_type text)
RETURNS TABLE (instantly_campaign_id text, campaign_name text) LANGUAGE sql STABLE AS $$
  SELECT s.instantly_campaign_id, s.campaign_name FROM mql_email_sequences s
  WHERE s.lead_type = p_lead_type AND s.is_active;
$$;

CREATE OR REPLACE FUNCTION mql_update_email_campaign_by_lead_type(
  p_lead_type text,
  p_instantly_campaign_id text,
  p_campaign_name text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_email_sequences AS s (sequence_key, lead_type, instantly_campaign_id, campaign_name)
  VALUES ('campaign_' || p_lead_type, p_lead_type, p_instantly_campaign_id, p_campaign_name)
  ON CONFLICT (lead_type) DO UPDATE SET
    instantly_campaign_id = p_instantly_campaign_id,
    campaign_name         = COALESCE(p_campaign_name, s.campaign_name),
    is_active             = true;
$$;

CREATE OR REPLACE FUNCTION mql_get_cadence_config(p_cadence_name text DEFAULT 'mql_new')
RETURNS SETOF mql_cadence_config LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_cadence_config WHERE cadence_name = p_cadence_name AND is_active;
$$;

CREATE OR REPLACE FUNCTION mql_update_cadence_config(
  p_cadence_name text,
  p_schedule jsonb,
  p_description text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_cadence_config AS c (cadence_name, schedule, description)
  VALUES (p_cadence_name, p_schedule, p_description)
  ON CONFLICT (cadence_name) DO UPDATE SET
    schedule    = p_schedule,
    description = COALESCE(p_description, c.description);
$$;

CREATE OR REPLACE FUNCTION mql_get_ai_prompt(p_type text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT prompt_template FROM mql_ai_prompts WHERE type = p_type;
$$;

CREATE OR REPLACE FUNCTION mql_update_ai_prompt(p_type text, p_prompt_template text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_ai_prompts (type, prompt_template) VALUES (p_type, p_prompt_template)
  ON CONFLICT (type) DO UPDATE SET prompt_template = p_prompt_template;
$$;

CREATE OR REPLACE FUNCTION mql_get_generated_sequence(p_lead_id uuid)
RETURNS SETOF mql_generated_sequences LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_generated_sequences WHERE lead_id = p_lead_id;
$$;

-- NULL means "leave as is": email and SMS copy are written in separate calls.
CREATE OR REPLACE FUNCTION mql_upsert_generated_sequence(
  p_lead_id uuid,
  p_email1_subject text DEFAULT NULL, p_email1_body text DEFAULT NULL,
  p_email2_subject text DEFAULT NULL, p_email2_body text DEFAULT NULL,
  p_email3_subject text DEFAULT NULL, p_email3_body text DEFAULT NULL,
  p_email4_subject text DEFAULT NULL, p_email4_body text DEFAULT NULL,
  p_sms_1 text DEFAULT NULL, p_sms_2 text DEFAULT NULL, p_sms_3 text DEFAULT NULL,
  p_sms_4 text DEFAULT NULL, p_sms_5 text DEFAULT NULL, p_sms_6 text DEFAULT NULL,
  p_sms_7 text DEFAULT NULL,
  p_email_generation_status text DEFAULT NULL,
  p_sms_generation_status text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mql_generated_sequences AS g (
    lead_id, email1_subject, email1_body, email2_subject, email2_body, email3_subject, email3_body,
    email4_subject, email4_body, sms_1, sms_2, sms_3, sms_4, sms_5, sms_6, sms_7,
    email_generation_status, sms_generation_status)
  VALUES (
    p_lead_id, p_email1_subject, p_email1_body, p_email2_subject, p_email2_body, p_email3_subject, p_email3_body,
    p_email4_subject, p_email4_body, p_sms_1, p_sms_2, p_sms_3, p_sms_4, p_sms_5, p_sms_6, p_sms_7,
    p_email_generation_status, p_sms_generation_status)
  ON CONFLICT (lead_id) DO UPDATE SET
    email1_subject = COALESCE(EXCLUDED.email1_subject, g.email1_subject),
    email1_body    = COALESCE(EXCLUDED.email1_body, g.email1_body),
    email2_subject = COALESCE(EXCLUDED.email2_subject, g.email2_subject),
    email2_body    = COALESCE(EXCLUDED.email2_body, g.email2_body),
    email3_subject = COALESCE(EXCLUDED.email3_subject, g.email3_subject),
    email3_body    = COALESCE(EXCLUDED.email3_body, g.email3_body),
    email4_subject = COALESCE(EXCLUDED.email4_subject, g.email4_subject),
    email4_body    = COALESCE(EXCLUDED.email4_body, g.email4_body),
    sms_1 = COALESCE(EXCLUDED.sms_1, g.sms_1),
    sms_2 = COALESCE(EXCLUDED.sms_2, g.sms_2),
    sms_3 = COALESCE(EXCLUDED.sms_3, g.sms_3),
    sms_4 = COALESCE(EXCLUDED.sms_4, g.sms_4),
    sms_5 = COALESCE(EXCLUDED.sms_5, g.sms_5),
    sms_6 = COALESCE(EXCLUDED.sms_6, g.sms_6),
    sms_7 = COALESCE(EXCLUDED.sms_7, g.sms_7),
    email_generation_status = COALESCE(EXCLUDED.email_generation_status, g.email_generation_status),
    sms_generation_status   = COALESCE(EXCLUDED.sms_generation_status, g.sms_generation_status);
$$;

-- ============================================================================
-- Conversations
-- ============================================================================

CREATE OR REPLACE FUNCTION mql_upsert_conversation(p_lead_id uuid, p_channel text, p_messages jsonb)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO mql_conversations (lead_id, channel, messages)
  VALUES (p_lead_id, p_channel, p_messages)
  ON CONFLICT (lead_id, channel) DO UPDATE SET messages = EXCLUDED.messages
  RETURNING id;
$$;

CREATE OR REPLACE FUNCTION mql_get_conversation(p_lead_id uuid, p_channel text)
RETURNS SETOF mql_conversations LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_conversations WHERE lead_id = p_lead_id AND channel = p_channel;
$$;

CREATE OR REPLACE FUNCTION mql_get_lead_conversation(p_lead_id uuid)
RETURNS SETOF mql_conversations LANGUAGE sql STABLE AS $$
  SELECT * FROM mql_conversations WHERE lead_id = p_lead_id ORDER BY updated_at DESC;
$$;

CREATE OR REPLACE FUNCTION mql_get_conversations_list(
  p_page integer DEFAULT 1,
  p_limit integer DEFAULT 25,
  p_search text DEFAULT NULL,
  p_channel text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_lead_type text DEFAULT NULL
) RETURNS TABLE (
  id uuid, lead_id uuid, contact_name text, email text, phone text, company_name text,
  outreach_status text, channel text, message_count integer, last_message text,
  updated_at timestamptz, total_count bigint
) LANGUAGE sql STABLE AS $$
  SELECT c.id, c.lead_id, l.contact_name, l.email, l.phone, l.company_name,
         l.outreach_status, c.channel, jsonb_array_length(c.messages), c.messages -> -1 ->> 'content',
         c.updated_at, count(*) OVER ()
  FROM mql_conversations c JOIN leads l ON l.id = c.lead_id
  WHERE (p_channel IS NULL OR c.channel = p_channel)
    AND (p_status IS NULL OR l.outreach_status = p_status)
    AND (p_search IS NULL OR concat_ws(' ', l.contact_name, l.email, l.phone, l.company_name) ILIKE '%' || p_search || '%')
    AND mql_lead_matches_type(l, p_lead_type)
  ORDER BY c.updated_at DESC, c.id
  LIMIT p_limit OFFSET GREATEST(p_page - 1, 0) * p_limit;
$$;

CREATE OR REPLACE FUNCTION mql_get_lead_calls(p_lead_id uuid)
RETURNS SETOF calls_data LANGUAGE sql STABLE AS $$
  SELECT * FROM calls_data WHERE lead_id = p_lead_id::text ORDER BY created_at DESC;
$$;

-- Appends one line to the lead's plain text transcript (conversations table).
-- The lead row is locked so two webhooks cannot create two conversation rows.
CREATE OR REPLACE FUNCTION mql_append_transcript_line(p_lead_id uuid, p_type text, p_text text, p_direction text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_conv uuid;
BEGIN
  SELECT l.conversation INTO v_conv FROM leads l WHERE l.id = p_lead_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_conv IS NULL THEN
    INSERT INTO conversations (lead, conversation_type, created_at_date)
    VALUES (p_lead_id, p_type, current_date) RETURNING id INTO v_conv;
    UPDATE leads SET conversation = v_conv WHERE id = p_lead_id;
  END IF;
  UPDATE conversations SET
    all_messages_content = concat_ws(E'\n\n', NULLIF(all_messages_content, ''),
                             '[' || now()::text || '] [' || p_type || ' ' || p_direction || ']: ' || p_text),
    updated_at_date = current_date
  WHERE id = v_conv;
END;
$$;

CREATE OR REPLACE FUNCTION mql_append_sms_message(p_lead_id uuid, p_message_text text, p_direction text)
RETURNS void LANGUAGE sql AS $$
  SELECT mql_append_transcript_line(p_lead_id, 'sms', p_message_text, p_direction);
$$;

CREATE OR REPLACE FUNCTION mql_append_email_message(p_lead_id uuid, p_message_text text, p_direction text)
RETURNS void LANGUAGE sql AS $$
  SELECT mql_append_transcript_line(p_lead_id, 'email', p_message_text, p_direction);
$$;

-- ============================================================================
-- Counters and analytics
-- ============================================================================

CREATE OR REPLACE FUNCTION increment_call_analytics(p_column_name text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_column_name NOT IN (
    'calls_sent', 'calls_picked_up', 'not_picked_up', 'voicemails', 'interested', 'offer_rejected',
    'requested_callback', 'sent_info_email', 'incorrect_contact_info', 'appointments_booked',
    'appointment_booking_failed'
  ) THEN
    RAISE EXCEPTION 'unknown call analytics column: %', p_column_name;
  END IF;
  EXECUTE format(
    'INSERT INTO call_daily_stats AS s (stat_date, %1$I) VALUES (current_date, 1)
     ON CONFLICT (stat_date) DO UPDATE SET %1$I = s.%1$I + 1', p_column_name);
END;
$$;

CREATE OR REPLACE FUNCTION increment_sms_analytics(
  p_date date,
  p_messages_sent integer DEFAULT 0,
  p_messages_replied_to integer DEFAULT 0
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO sms_daily_stats AS s (stat_date, messages_sent, messages_replied_to)
  VALUES (p_date, p_messages_sent, p_messages_replied_to)
  ON CONFLICT (stat_date) DO UPDATE SET
    messages_sent       = s.messages_sent + EXCLUDED.messages_sent,
    messages_replied_to = s.messages_replied_to + EXCLUDED.messages_replied_to;
$$;

CREATE OR REPLACE FUNCTION increment_email_analytics(
  p_date date,
  p_replied integer DEFAULT 0,
  p_emails_sent integer DEFAULT 0
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO email_daily_stats AS s (stat_date, emails_sent, replied)
  VALUES (p_date, p_emails_sent, p_replied)
  ON CONFLICT (stat_date) DO UPDATE SET
    emails_sent = s.emails_sent + EXCLUDED.emails_sent,
    replied     = s.replied + EXCLUDED.replied;
$$;

CREATE OR REPLACE FUNCTION mql_get_sms_analytics()
RETURNS TABLE (messages_sent bigint, messages_replied_to bigint, messages_sent_today bigint, messages_replied_to_today bigint)
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(s.messages_sent), 0),
         COALESCE(sum(s.messages_replied_to), 0),
         COALESCE(sum(s.messages_sent) FILTER (WHERE s.stat_date = current_date), 0),
         COALESCE(sum(s.messages_replied_to) FILTER (WHERE s.stat_date = current_date), 0)
  FROM sms_daily_stats s;
$$;

CREATE OR REPLACE FUNCTION mql_get_call_analytics()
RETURNS TABLE (
  calls_sent bigint, calls_picked_up bigint, not_picked_up bigint, voicemails bigint, interested bigint,
  offer_rejected bigint, requested_callback bigint, sent_info_email bigint, incorrect_contact_info bigint,
  appointments_booked bigint, appointment_booking_failed bigint
) LANGUAGE sql STABLE AS $$
  SELECT COALESCE(sum(s.calls_sent), 0), COALESCE(sum(s.calls_picked_up), 0),
         COALESCE(sum(s.not_picked_up), 0), COALESCE(sum(s.voicemails), 0),
         COALESCE(sum(s.interested), 0), COALESCE(sum(s.offer_rejected), 0),
         COALESCE(sum(s.requested_callback), 0), COALESCE(sum(s.sent_info_email), 0),
         COALESCE(sum(s.incorrect_contact_info), 0), COALESCE(sum(s.appointments_booked), 0),
         COALESCE(sum(s.appointment_booking_failed), 0)
  FROM call_daily_stats s;
$$;

CREATE OR REPLACE FUNCTION mql_get_db_email_analytics()
RETURNS TABLE (
  emails_sent bigint, emails_replied bigint, cold_emails_sent bigint, cold_replies bigint,
  cold_interested bigint, cold_appointments_booked bigint
) LANGUAGE sql STABLE AS $$
  SELECT
    (SELECT count(*) FROM mql_outreach_logs o WHERE o.action_type = 'email' AND o.status = 'sent'),
    (SELECT COALESCE(sum(e.replied), 0) FROM email_daily_stats e),
    COALESCE(sum(c.emails_sent), 0), COALESCE(sum(c.replies), 0),
    COALESCE(sum(c.interested), 0), COALESCE(sum(c.appointments_booked), 0)
  FROM cold_email_daily_stats c;
$$;

CREATE OR REPLACE FUNCTION mql_get_outreach_analytics_by_type(p_lead_type text DEFAULT NULL)
RETURNS TABLE (action_type text, status text, total bigint) LANGUAGE sql STABLE AS $$
  SELECT o.action_type, o.status, count(*)
  FROM mql_outreach_logs o
  WHERE p_lead_type IS NULL
     OR o.lead_id IN (SELECT l.id FROM leads l WHERE mql_lead_matches_type(l, p_lead_type))
  GROUP BY o.action_type, o.status
  ORDER BY o.action_type, o.status;
$$;

-- ============================================================================
-- Cold SMS and cold email
-- ============================================================================

CREATE OR REPLACE FUNCTION cold_sms_get_sequences()
RETURNS SETOF cold_sms_sequences LANGUAGE sql STABLE AS $$
  SELECT * FROM cold_sms_sequences ORDER BY step_number;
$$;

CREATE OR REPLACE FUNCTION cold_sms_update_sequence(
  p_key text,
  p_sub_messages jsonb,
  p_is_active boolean,
  p_notes text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  UPDATE cold_sms_sequences SET sub_messages = p_sub_messages, is_active = p_is_active, notes = p_notes
  WHERE sequence_key = p_key;
$$;

-- Read only: the scheduler claims each lead with cold_sms_lock_lead afterwards.
CREATE OR REPLACE FUNCTION cold_sms_get_eligible_leads(p_limit integer DEFAULT 10)
RETURNS SETOF leads LANGUAGE sql STABLE AS $$
  SELECT * FROM leads
  WHERE cold_sms_status = 'active'
    AND cold_sms_lock = false
    AND outreach_paused = false
    AND cold_sms_next_at <= now()
    AND phone IS NOT NULL
  ORDER BY cold_sms_next_at
  LIMIT p_limit;
$$;

-- Atomic claim: true for exactly one caller. Due time is rechecked so a stale
-- list cannot send the same step twice.
CREATE OR REPLACE FUNCTION cold_sms_lock_lead(p_lead_id uuid)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE leads SET cold_sms_lock = true
  WHERE id = p_lead_id
    AND cold_sms_lock = false
    AND outreach_paused = false
    AND cold_sms_status = 'active'
    AND cold_sms_next_at <= now();
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION cold_sms_unlock_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET cold_sms_lock = false WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_complete_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET cold_sms_status = 'completed', cold_sms_next_at = NULL, cold_sms_lock = false
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_advance_plan(p_lead_id uuid, p_next_step integer, p_next_at timestamptz)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET cold_sms_current_step = p_next_step, cold_sms_next_at = p_next_at, cold_sms_lock = false
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_log_attempt(
  p_lead_id uuid,
  p_step integer DEFAULT NULL,
  p_key text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_sub_idx integer DEFAULT NULL,
  p_text text DEFAULT NULL,
  p_telnyx_id text DEFAULT NULL,
  p_error text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cold_sms_outreach_logs
    (lead_id, step_number, step_key, status, sub_index, message_text, telnyx_message_id, error_message)
  VALUES (p_lead_id, p_step, p_key, p_status, p_sub_idx, p_text, p_telnyx_id, p_error);
  UPDATE leads SET cold_sms_messages_sent = cold_sms_messages_sent + 1
  WHERE id = p_lead_id AND p_status = 'sent';
$$;

CREATE OR REPLACE FUNCTION cold_sms_get_or_create_conversation(p_lead_id uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_conv uuid;
BEGIN
  SELECT l.conversation INTO v_conv FROM leads l WHERE l.id = p_lead_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lead not found: %', p_lead_id;
  END IF;
  IF v_conv IS NULL THEN
    INSERT INTO conversations (lead, conversation_type, created_at_date)
    VALUES (p_lead_id, 'sms', current_date) RETURNING id INTO v_conv;
    UPDATE leads SET conversation = v_conv WHERE id = p_lead_id;
  END IF;
  RETURN v_conv;
END;
$$;

CREATE OR REPLACE FUNCTION cold_sms_append_conversation(
  p_conversation_id uuid,
  p_is_first boolean,
  p_direction text,
  p_text text
) RETURNS void LANGUAGE sql AS $$
  UPDATE conversations SET
    all_messages_content = concat_ws(E'\n\n',
      CASE WHEN p_is_first THEN NULL ELSE NULLIF(all_messages_content, '') END,
      '[' || now()::text || '] [' || p_direction || ']: ' || p_text),
    updated_at_date = current_date
  WHERE id = p_conversation_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_insert_message(
  p_lead_id uuid,
  p_conversation_id uuid,
  p_last_text text,
  p_full_text text,
  p_telnyx_id text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cold_sms_messages (lead_id, conversation_id, last_text, full_text, telnyx_message_id)
  VALUES (p_lead_id, p_conversation_id, p_last_text, p_full_text, p_telnyx_id);
$$;

CREATE OR REPLACE FUNCTION cold_sms_update_reply_fields(p_lead_id uuid, p_reply_text text)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET cold_sms_replied = true, last_sms_reply_received_text = p_reply_text
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_opt_out_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    cold_sms_status = 'opted_out',
    cold_sms_next_at = NULL,
    cold_sms_lock = false,
    cold_sms_chatback_followup_active = false,
    outreach_status = 'opted_out'
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_set_chatback_followup_active(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    cold_sms_chatback_followup_active = true,
    cold_sms_chatback_followup_count = 0,
    cold_sms_chatback_last_outbound_at = now()
  WHERE id = p_lead_id AND cold_sms_status IS DISTINCT FROM 'opted_out';
$$;

CREATE OR REPLACE FUNCTION cold_sms_deactivate_chatback_followup(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET cold_sms_chatback_followup_active = false, cold_sms_chatback_followup_count = 0
  WHERE id = p_lead_id;
$$;

-- The anchor time is not moved: follow ups are timed from the last real reply.
CREATE OR REPLACE FUNCTION cold_sms_increment_chatback_followup(
  p_lead_id uuid,
  p_follow_count integer,
  p_is_last boolean
) RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    cold_sms_chatback_followup_count = p_follow_count,
    cold_sms_chatback_followup_active = NOT p_is_last
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_sms_upsert_analytics(
  p_date date,
  p_messages_sent integer DEFAULT 0,
  p_replies integer DEFAULT 0,
  p_interested integer DEFAULT 0
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cold_sms_daily_stats AS s (stat_date, messages_sent, replies, interested)
  VALUES (p_date, p_messages_sent, p_replies, p_interested)
  ON CONFLICT (stat_date) DO UPDATE SET
    messages_sent = s.messages_sent + EXCLUDED.messages_sent,
    replies       = s.replies + EXCLUDED.replies,
    interested    = s.interested + EXCLUDED.interested;
$$;

CREATE OR REPLACE FUNCTION cold_email_upsert_analytics(
  p_date date,
  p_emails_sent integer DEFAULT 0,
  p_replies integer DEFAULT 0,
  p_interested integer DEFAULT 0,
  p_appointments_booked integer DEFAULT 0
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cold_email_daily_stats AS s (stat_date, emails_sent, replies, interested, appointments_booked)
  VALUES (p_date, p_emails_sent, p_replies, p_interested, p_appointments_booked)
  ON CONFLICT (stat_date) DO UPDATE SET
    emails_sent         = s.emails_sent + EXCLUDED.emails_sent,
    replies             = s.replies + EXCLUDED.replies,
    interested          = s.interested + EXCLUDED.interested,
    appointments_booked = s.appointments_booked + EXCLUDED.appointments_booked;
$$;

CREATE OR REPLACE FUNCTION cold_email_mark_replied(
  p_lead_id uuid,
  p_eaccount text DEFAULT NULL,
  p_reply_uuid text DEFAULT NULL,
  p_reply_text text DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    email_replied_to         = true,
    last_reply_from_lead     = p_reply_text,
    cold_email_replies_count = COALESCE(cold_email_replies_count, 0) + 1,
    chatback_reply_uuid      = COALESCE(p_reply_uuid, chatback_reply_uuid),
    chatback_reply_eaccount  = COALESCE(p_eaccount, chatback_reply_eaccount)
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cold_log_event(
  p_lead_id uuid DEFAULT NULL,
  p_lead_email text DEFAULT NULL,
  p_event_type text DEFAULT NULL,
  p_channel text DEFAULT NULL,
  p_direction text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_step_key text DEFAULT NULL,
  p_tonality text DEFAULT NULL,
  p_message_text text DEFAULT NULL,
  p_ai_prompt text DEFAULT NULL,
  p_ai_response_raw text DEFAULT NULL,
  p_http_method text DEFAULT NULL,
  p_http_endpoint text DEFAULT NULL,
  p_http_request_body jsonb DEFAULT NULL,
  p_http_response_status integer DEFAULT NULL,
  p_http_response_body jsonb DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_metadata jsonb DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO cold_leads_logs (
    lead_id, lead_email, event_type, channel, direction, status, step_key, tonality, message_text,
    ai_prompt, ai_response_raw, http_method, http_endpoint, http_request_body, http_response_status,
    http_response_body, error_message, metadata)
  VALUES (
    p_lead_id, p_lead_email, p_event_type, p_channel, p_direction, p_status, p_step_key, p_tonality, p_message_text,
    p_ai_prompt, p_ai_response_raw, p_http_method, p_http_endpoint, p_http_request_body, p_http_response_status,
    p_http_response_body, p_error_message, p_metadata);
$$;

-- ============================================================================
-- No show follow ups
-- ============================================================================

-- Claims the next due step of one channel ('call' or 'sms') by moving
-- last_followup_step forward, so no step is handed out twice.
CREATE OR REPLACE FUNCTION claim_due_no_show_steps(p_channel text)
RETURNS TABLE (row_id uuid, l_id uuid, c_id uuid, s_no integer, d_no integer, a_type text, t_tz text)
LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  f record;
  s jsonb;
BEGIN
  FOR f IN
    SELECT n.id, n.lead_id, n.followup_plan, n.timezone, n.last_followup_step, l.conversation
    FROM no_show_followups n JOIN leads l ON l.id = n.lead_id
    WHERE n.continue_followup_or_not
      AND COALESCE(n.status, '') NOT IN ('completed', 'completed_rebooked', 'booked', 'interested', 'rejected')
      AND l.outreach_paused = false
      AND jsonb_typeof(n.followup_plan -> 'full_schedule') = 'array'
    ORDER BY n.created_at
    FOR UPDATE OF n SKIP LOCKED
  LOOP
    SELECT e INTO s
    FROM jsonb_array_elements(f.followup_plan -> 'full_schedule') e
    WHERE (e ->> 'step')::integer > COALESCE(f.last_followup_step, 0)
    ORDER BY (e ->> 'step')::integer
    LIMIT 1;

    IF s IS NULL
       OR s ->> 'action' NOT LIKE p_channel || '%'
       OR (s ->> 'scheduled_at_local')::timestamptz > now() THEN
      CONTINUE;
    END IF;

    UPDATE no_show_followups
    SET last_followup_step = (s ->> 'step')::integer, last_followup_at = now()
    WHERE id = f.id;

    row_id := f.id;
    l_id   := f.lead_id;
    c_id   := f.conversation;
    s_no   := (s ->> 'step')::integer;
    d_no   := (s ->> 'day')::integer;
    a_type := s ->> 'action';
    t_tz   := f.timezone;
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION get_due_no_show_followups_call()
RETURNS TABLE (row_id uuid, l_id uuid, c_id uuid, s_no integer, d_no integer, a_type text, t_tz text)
LANGUAGE sql AS $$
  SELECT * FROM claim_due_no_show_steps('call');
$$;

CREATE OR REPLACE FUNCTION get_due_no_show_followups_sms()
RETURNS TABLE (row_id uuid, l_id uuid, c_id uuid, s_no integer, d_no integer, a_type text, t_tz text)
LANGUAGE sql AS $$
  SELECT * FROM claim_due_no_show_steps('sms');
$$;

-- ============================================================================
-- Closed lost
-- ============================================================================

CREATE OR REPLACE FUNCTION cl_get_eligible_leads(p_limit integer DEFAULT 10)
RETURNS TABLE (
  lead_id uuid, contact_name text, phone text, email text, company_name text,
  hubspot_contact_vid text, hubspot_contact_summary text,
  next_outreach_json jsonb, outreach_plan jsonb,
  cl_deal_lost_reason text, cl_deal_name text, cl_last_name text,
  cl_close_date text, cl_rep_name text, cl_latest_traffic_source text,
  lead_campaign_type text
) LANGUAGE sql AS $$
  WITH due AS (
    SELECT id FROM leads
    WHERE "type of lead" = 'closedLostHubspotList'
      AND outreach_status = 'active'
      AND outreach_lock = false
      AND outreach_paused = false
      AND next_outreach_at <= now()
    ORDER BY next_outreach_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE leads l SET outreach_lock = true
  FROM due WHERE l.id = due.id
  RETURNING l.id, l.contact_name, l.phone, l.email, l.company_name,
    l.hubspot_contact_vid, l."hubspotContactSummary",
    l.next_outreach_json::jsonb, l.outreach_plan,
    l.cl_deal_lost_reason, l.cl_deal_name, l.cl_last_name,
    l.cl_close_date, l.cl_rep_name, l.cl_latest_traffic_source,
    l.lead_campaign_type;
$$;

CREATE OR REPLACE FUNCTION cl_unlock_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET outreach_lock = false WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cl_advance_lead(p_lead_id uuid, p_next_outreach_json jsonb, p_next_outreach_at timestamptz)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET
    next_outreach_json = p_next_outreach_json::text,
    next_outreach_at   = p_next_outreach_at,
    last_outreach_at   = now(),
    outreach_lock      = false
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cl_complete_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET outreach_status = 'completed', outreach_lock = false, mql_completed_at = now()
  WHERE id = p_lead_id;
$$;

CREATE OR REPLACE FUNCTION cl_skip_lead(p_lead_id uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE leads SET outreach_status = 'skipped', outreach_lock = false WHERE id = p_lead_id;
$$;
