-- smoke.sql
-- Calls every function the application uses, with named arguments as the API
-- sends them, and checks the columns and values the TypeScript reads.
-- Run on an empty database after 01 to 04. Everything is rolled back.
\set ON_ERROR_STOP on
SET client_min_messages = warning;
BEGIN;

-- Fails unless the row exists and has every listed column.
CREATE FUNCTION pg_temp.has_cols(label text, r jsonb, cols text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  missing text[];
BEGIN
  IF r IS NULL THEN RAISE EXCEPTION '%: no row returned', label; END IF;
  SELECT array_agg(c) INTO missing FROM unnest(cols) c WHERE NOT r ? c;
  IF missing IS NOT NULL THEN RAISE EXCEPTION '%: missing columns %', label, missing; END IF;
END;
$$;

SET LOCAL ROLE service_role;

-- Test leads: main cadence, closed lost, cold SMS, no show.
INSERT INTO leads (id, contact_name, email, phone, company_name, outreach_status, "mqlLeadNewOrExisting",
                   next_outreach_at, next_outreach_json, outreach_plan)
VALUES ('00000000-0000-0000-0000-00000000000a', 'Test One', 'one@example.com', '+15550100001', 'Example A', 'active', 'new',
        now() - interval '1 minute',
        '{"step":1,"action":"call_1","scheduled_at_local":"2030-01-01T10:00:00Z"}',
        '{"full_schedule":[{"step":1,"action":"call_1","scheduled_at_local":"2030-01-01T10:00:00Z"}]}');
INSERT INTO leads (id, contact_name, email, phone, "type of lead", outreach_status, next_outreach_at,
                   next_outreach_json, outreach_plan, "hubspotContactSummary")
VALUES ('00000000-0000-0000-0000-00000000000b', 'Test Two', 'two@example.com', '+15550100002', 'closedLostHubspotList', 'active',
        now() - interval '1 minute', '{"step":1,"action":"call_1"}', '{"full_schedule":[]}', 'Example summary');
INSERT INTO leads (id, contact_name, email, phone, cold_sms_status, cold_sms_next_at)
VALUES ('00000000-0000-0000-0000-00000000000c', 'Test Three', 'three@example.com', '+15550100003', 'active', now() - interval '1 minute');
INSERT INTO leads (id, contact_name, email, phone)
VALUES ('00000000-0000-0000-0000-00000000000d', 'Test Four', 'four@example.com', '+15550100004');

-- Main cadence ----------------------------------------------------------------
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-00000000000a';
  r jsonb;
BEGIN
  SELECT to_jsonb(x) INTO r FROM mql_lock_and_get_leads(p_limit => 10) x;
  PERFORM pg_temp.has_cols('mql_lock_and_get_leads', r, ARRAY[
    'id','contact_name','email','phone','company_name','location','outreach_plan','next_outreach_json','next_outreach_at',
    'outreach_status','mql_current_step','hubspot_contact_vid','hubspotContactSummary','last_sms_sent','sms_messages_sent',
    'leadlist_used','hubspot_contact_url','exactLocationToUseForSms','website','personal_phone_number','first_call_or_second',
    'mqlLeadNewOrExisting','status','voice_used','first_call_sent_or_not','first_call_sent_at','all_calls_sent_timestamps',
    'last_called_at','call_summary','followup_call_human_pickup_detected','followup_lock','appointment_booked_for',
    'appointment_booked_for_hubspot_tz','hubspot_meeting_link','appointment_noshow_followup_sequence_active',
    'followup_attempt_count','instantly_lead_id','email_replied_to','replied_to_emails_count','last_reply_from_lead',
    'sms_replied_to_or_not','last_sms_reply_received_text','last_message_replied_to','error_details','lead_type',
    'lead_campaign_type','booking_link_sent','booking_link_sent_at','booking_follow_up_count','booking_last_follow_up_at',
    'hubspot_poll_done','booking_deactivated','booking_link_channel','chatback_followup_active','chatback_last_outbound_at',
    'chatback_followup_count','chatback_last_followup_at','chatback_followup_channel','chatback_reply_uuid',
    'chatback_reply_eaccount','appt_sms_24h_sent_at','appt_sms_2h_sent_at','outreach_paused','outreach_paused_at']);
  ASSERT r->>'id' = a::text, 'wrong lead locked';
  ASSERT jsonb_typeof(r->'next_outreach_json') = 'string', 'next_outreach_json must be a string';
  ASSERT (SELECT count(*) FROM mql_lock_and_get_leads(p_limit => 10)) = 0, 'locked lead handed out twice';

  PERFORM mql_advance_lead_outreach(p_lead_id => a, p_current_step => 'call_1',
    p_next_outreach_json => '{"step":2,"action":"text_1","scheduled_at_local":"2030-01-01T10:10:00Z"}',
    p_next_outreach_at => '2030-01-01T10:10:00Z', p_server_status => 'ok');
  ASSERT (SELECT NOT outreach_lock AND mql_current_step = 'call_1' FROM leads WHERE id = a), 'advance failed';
  PERFORM mql_release_lead_lock(p_lead_id => a, p_error_message => 'outside call window');
  ASSERT (SELECT mql_last_error = 'outside call window' FROM leads WHERE id = a), 'release failed';
  PERFORM mql_update_lead_after_sms(p_lead_id => a, p_message_content => 'Hello', p_from_number => '+15550100009');
  PERFORM mql_update_lead_after_email(p_lead_id => a, p_campaign_id => 'campaign-id', p_instantly_lead_id => 'lead-id', p_eaccount => 'sender@example.com');
  PERFORM mql_update_lead_after_sms_reply(p_lead_id => a, p_inbound_message => 'Yes', p_ai_reply => 'Great');
  PERFORM mql_update_lead_after_email_reply(p_lead_id => a, p_inbound_message => 'Thanks');
  PERFORM increment_lead_processing(p_lead_id => a);
  PERFORM increment_lead_processing(lead_id => a);
  ASSERT (SELECT processing_count = 2 AND email_replied_to AND sms_replied_to_or_not AND last_sms_sent IS NOT NULL
          FROM leads WHERE id = a), 'lead updates failed';
  PERFORM mql_complete_lead_outreach(p_lead_id => a, p_final_step => 'call_5');
  ASSERT (SELECT outreach_status = 'completed' AND mql_completed_at IS NOT NULL FROM leads WHERE id = a), 'complete failed';

  r := emergency_pause_leads();
  ASSERT (r->>'paused_count')::int = 4, 'pause count';
  UPDATE leads SET outreach_status = 'active', next_outreach_at = now() WHERE id = a;
  ASSERT (SELECT count(*) FROM mql_lock_and_get_leads(p_limit => 10)) = 0, 'paused lead was locked';
  ASSERT (SELECT count(*) FROM cl_get_eligible_leads(p_limit => 10)) = 0, 'paused closed lost lead was locked';
  ASSERT NOT cold_sms_lock_lead(p_lead_id => '00000000-0000-0000-0000-00000000000c'), 'paused cold lead was locked';
  ASSERT (emergency_resume_leads(p_paused_before => '2000-01-01T00:00:00Z')->>'resumed_count')::int = 0, 'resume cutoff ignored';
  ASSERT (emergency_resume_leads()->>'resumed_count')::int = 4, 'resume count';
END;
$$;

-- Logs, lists, dashboard ------------------------------------------------------
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-00000000000a';
  r jsonb;
  v uuid;
  log_cols text[] := ARRAY['id','lead_id','lead_phone','lead_email','lead_name','action_type','sequence_step','status',
    'ultravox_call_id','telnyx_message_id','instantly_lead_id','error_message','triggered_at'];
BEGIN
  v := mql_log_outreach_attempt(p_lead_id => a, p_action_type => 'call', p_sequence_step => 'call_1', p_status => 'sent',
         p_lead_phone => '+15550100001', p_lead_email => NULL, p_lead_name => 'Test One',
         p_ultravox_call_id => 'call-1', p_raw_response => '{"ok":true}', p_error_message => NULL);
  ASSERT v IS NOT NULL, 'no log id';

  SELECT to_jsonb(x) INTO r FROM mql_get_logs_paginated(p_page => 1, p_limit => 25, p_lead_id => a, p_action_type => 'call',
    p_status => 'sent', p_date_from => now() - interval '1 day', p_date_to => now() + interval '1 day', p_search => 'Test') x;
  PERFORM pg_temp.has_cols('mql_get_logs_paginated', r, log_cols || 'total_count'::text);
  SELECT to_jsonb(x) INTO r FROM mql_get_lead_logs(p_lead_id => a, p_limit => 5) x;
  PERFORM pg_temp.has_cols('mql_get_lead_logs', r, log_cols);

  SELECT to_jsonb(x) INTO r FROM mql_get_leads_paginated(p_page => 1, p_limit => 25, p_status => 'active',
    p_date_from => now() - interval '1 day', p_date_to => now() + interval '1 day', p_search => 'Example A', p_lead_type => 'mql') x;
  PERFORM pg_temp.has_cols('mql_get_leads_paginated', r, ARRAY['id','contact_name','email','phone','company_name','location',
    'outreach_status','mql_current_step','mql_server_status','next_outreach_at','last_outreach_at','mql_completed_at',
    'leadlist_used','hubspot_contact_url','created_at','total_count']);
  ASSERT (r->>'total_count')::int = 1, 'total_count';

  SELECT to_jsonb(x) INTO r FROM mql_get_lead_detail(p_lead_id => a) x;
  PERFORM pg_temp.has_cols('mql_get_lead_detail', r, ARRAY['id','email','outreach_status']);

  SELECT to_jsonb(x) INTO r FROM mql_get_dashboard_stats(p_lead_type => 'mql') x;
  PERFORM pg_temp.has_cols('mql_get_dashboard_stats', r, ARRAY['active_leads','completed_leads','calls_sent_today',
    'sms_sent_today','emails_sent_today','replies_received','errors_today','total_sent_today']);
  ASSERT (r->>'calls_sent_today')::int = 1, 'calls_sent_today';
  SELECT to_jsonb(x) INTO r FROM mql_get_dashboard_stats() x;
  ASSERT r IS NOT NULL, 'dashboard without arguments';

  PERFORM mql_log_email_event(p_lead_id => a, p_event_type => 'email_sent', p_email_subject => 'Hi',
    p_email_body => 'Body', p_instantly_lead_id => 'lead-id');

  UPDATE mql_outreach_logs SET triggered_at = now() - interval '200 days' WHERE id = v;
  ASSERT mql_archive_old_logs(p_days_old => 90) = 1, 'archive count';
  ASSERT (SELECT count(*) FROM mql_outreach_logs_archive) = 1, 'archive row';
END;
$$;

-- Templates, cadence, prompts, generated copy ---------------------------------
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-00000000000a';
  r jsonb;
BEGIN
  SELECT to_jsonb(x) INTO r FROM mql_get_sms_sequences() x LIMIT 1;
  PERFORM pg_temp.has_cols('mql_get_sms_sequences', r, ARRAY['id','sequence_key','message_template','is_active','notes','updated_at']);
  SELECT to_jsonb(x) INTO r FROM mql_get_email_sequences() x LIMIT 1;
  PERFORM pg_temp.has_cols('mql_get_email_sequences', r, ARRAY['id','sequence_key','instantly_campaign_id','campaign_name','is_active','notes','updated_at']);

  PERFORM mql_update_sms_sequence(p_sequence_key => 'text_1', p_message_template => 'Changed');
  ASSERT (SELECT message_template = 'Changed' AND notes = 'Example' FROM mql_sms_sequences WHERE sequence_key = 'text_1'), 'sms update';
  PERFORM mql_update_email_sequence(p_sequence_key => 'email_1', p_instantly_campaign_id => 'c1', p_campaign_name => 'One', p_is_active => true, p_notes => 'n');
  PERFORM mql_update_email_campaign_by_lead_type(p_lead_type => 'new', p_instantly_campaign_id => 'c-new', p_campaign_name => 'New');
  SELECT to_jsonb(x) INTO r FROM mql_get_email_campaign_by_lead_type(p_lead_type => 'new') x;
  PERFORM pg_temp.has_cols('mql_get_email_campaign_by_lead_type', r, ARRAY['instantly_campaign_id','campaign_name']);
  ASSERT r->>'instantly_campaign_id' = 'c-new', 'campaign id';
  ASSERT EXISTS (SELECT 1 FROM mql_get_email_campaign_by_lead_type(p_lead_type => 'info_request')), 'info_request row';

  SELECT to_jsonb(x) INTO r FROM mql_get_cadence_config(p_cadence_name => 'mql_new') x;
  PERFORM pg_temp.has_cols('mql_get_cadence_config', r, ARRAY['id','cadence_name','description','schedule','is_active','updated_at']);
  ASSERT jsonb_typeof(r->'schedule'->'day_1') = 'array', 'mql_new shape';
  ASSERT (SELECT count(*) FROM mql_get_cadence_config()) = 1, 'default cadence';
  ASSERT (SELECT jsonb_typeof(schedule->'day_1') FROM mql_get_cadence_config(p_cadence_name => 'mql_existing')) = 'array', 'mql_existing shape';
  PERFORM mql_update_cadence_config(p_cadence_name => 'mql_new', p_schedule => '{"day_1":["call_1"]}', p_description => 'x');

  ASSERT mql_get_ai_prompt(p_type => 'email_sequence') LIKE '%email_1%', 'email prompt';
  ASSERT mql_get_ai_prompt(p_type => 'sms_sequence') LIKE '%sms_1%', 'sms prompt';
  PERFORM mql_update_ai_prompt(p_type => 'sms_sequence', p_prompt_template => 'new');
  ASSERT mql_get_ai_prompt(p_type => 'sms_sequence') = 'new', 'prompt update';

  PERFORM mql_upsert_generated_sequence(p_lead_id => a, p_email1_subject => 'S', p_email1_body => 'B', p_sms_1 => NULL,
    p_email_generation_status => 'generated', p_sms_generation_status => NULL);
  PERFORM mql_upsert_generated_sequence(p_lead_id => a, p_email1_subject => NULL, p_sms_1 => 'T',
    p_sms_generation_status => 'generated');
  SELECT to_jsonb(x) INTO r FROM mql_get_generated_sequence(p_lead_id => a) x;
  PERFORM pg_temp.has_cols('mql_get_generated_sequence', r, ARRAY['lead_id','email1_subject','email1_body','email2_subject',
    'email2_body','email3_subject','email3_body','email4_subject','email4_body','sms_1','sms_2','sms_3','sms_4','sms_5',
    'sms_6','sms_7','email_generation_status','sms_generation_status']);
  ASSERT r->>'email1_subject' = 'S' AND r->>'sms_1' = 'T', 'second upsert erased earlier copy';
END;
$$;

-- Conversations and calls -----------------------------------------------------
DO $$
DECLARE
  a uuid := '00000000-0000-0000-0000-00000000000a';
  r jsonb;
  v uuid;
BEGIN
  v := mql_upsert_conversation(p_lead_id => a, p_channel => 'sms', p_messages => '[{"role":"user","content":"Hi","timestamp":"2030-01-01T00:00:00Z"}]');
  ASSERT v = mql_upsert_conversation(p_lead_id => a, p_channel => 'sms', p_messages => '[{"role":"user","content":"Hi again","timestamp":"2030-01-01T00:00:00Z"}]'), 'upsert id';
  SELECT to_jsonb(x) INTO r FROM mql_get_conversation(p_lead_id => a, p_channel => 'sms') x;
  PERFORM pg_temp.has_cols('mql_get_conversation', r, ARRAY['id','lead_id','channel','messages','updated_at']);
  ASSERT (SELECT count(*) FROM mql_get_conversation(p_lead_id => a, p_channel => 'email')) = 0, 'empty conversation';
  SELECT to_jsonb(x) INTO r FROM mql_get_lead_conversation(p_lead_id => a) x;
  PERFORM pg_temp.has_cols('mql_get_lead_conversation', r, ARRAY['id','channel','messages']);
  SELECT to_jsonb(x) INTO r FROM mql_get_conversations_list(p_page => 1, p_limit => 25, p_search => 'Test', p_channel => 'sms',
    p_status => 'active', p_lead_type => 'mql') x;
  PERFORM pg_temp.has_cols('mql_get_conversations_list', r, ARRAY['lead_id','channel','total_count']);

  PERFORM mql_append_sms_message(p_lead_id => a, p_message_text => 'in', p_direction => 'received');
  PERFORM mql_append_email_message(p_lead_id => a, p_message_text => 'out', p_direction => 'sent');
  ASSERT (SELECT count(*) = 1 AND bool_and(all_messages_content LIKE '%in%out%') FROM conversations WHERE lead = a), 'transcript';

  INSERT INTO calls_data (call_id, lead_id, created_at_date, call_made_at, total_duration_seconds, cost_to_show_in_cents)
  VALUES ('call-1', a::text, '12/31/2030', '12/31/2030, 1:00:00 PM', 61.5, '10');
  SELECT to_jsonb(x) INTO r FROM mql_get_lead_calls(p_lead_id => a) x;
  PERFORM pg_temp.has_cols('mql_get_lead_calls', r, ARRAY['id','call_id','call_status','call_transcript','call_summary','call_recording_url','created_at']);
END;
$$;

-- Counters and analytics ------------------------------------------------------
DO $$
DECLARE
  r jsonb;
  col text;
BEGIN
  FOREACH col IN ARRAY ARRAY['calls_sent','calls_picked_up','not_picked_up','voicemails','interested','offer_rejected',
    'requested_callback','sent_info_email','incorrect_contact_info','appointments_booked','appointment_booking_failed'] LOOP
    PERFORM increment_call_analytics(p_column_name => col);
  END LOOP;
  PERFORM increment_call_analytics(p_column_name => 'calls_sent');
  BEGIN
    PERFORM increment_call_analytics(p_column_name => 'stat_date; DROP TABLE leads');
    RAISE EXCEPTION 'unknown column accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'unknown column accepted' THEN RAISE; END IF;
  END;
  SELECT to_jsonb(x) INTO r FROM mql_get_call_analytics() x;
  ASSERT (r->>'calls_sent')::int = 2 AND (r->>'voicemails')::int = 1, 'call analytics';

  PERFORM increment_sms_analytics(p_date => current_date, p_messages_sent => 1);
  PERFORM increment_sms_analytics(p_date => current_date, p_messages_replied_to => 1);
  SELECT to_jsonb(x) INTO r FROM mql_get_sms_analytics() x;
  ASSERT (r->>'messages_sent')::int = 1 AND (r->>'messages_replied_to')::int = 1, 'sms analytics';

  PERFORM increment_email_analytics(p_date => current_date, p_replied => 1);
  PERFORM cold_email_upsert_analytics(p_date => current_date, p_emails_sent => 0, p_replies => 1, p_interested => 1, p_appointments_booked => 0);
  PERFORM cold_email_upsert_analytics(p_date => current_date, p_emails_sent => 0, p_replies => 0, p_interested => 0, p_appointments_booked => 1);
  SELECT to_jsonb(x) INTO r FROM mql_get_db_email_analytics() x;
  ASSERT (r->>'emails_replied')::int = 1 AND (r->>'cold_replies')::int = 1 AND (r->>'cold_appointments_booked')::int = 1, 'email analytics';

  PERFORM mql_get_outreach_analytics_by_type();
  PERFORM mql_get_outreach_analytics_by_type(p_lead_type => 'cold');
END;
$$;

-- Cold SMS and cold email -----------------------------------------------------
DO $$
DECLARE
  c uuid := '00000000-0000-0000-0000-00000000000c';
  r jsonb;
  conv uuid;
BEGIN
  SELECT to_jsonb(x) INTO r FROM cold_sms_get_sequences() x LIMIT 1;
  PERFORM pg_temp.has_cols('cold_sms_get_sequences', r, ARRAY['id','sequence_key','step_number','sub_messages','offset_hours_after_prev','is_active','notes','updated_at']);
  ASSERT r->'sub_messages' ? 'message_1', 'sub_messages shape';
  PERFORM cold_sms_update_sequence(p_key => 'sms_1', p_sub_messages => '{"message_1":"Hi"}', p_is_active => true, p_notes => NULL);

  SELECT to_jsonb(x) INTO r FROM cold_sms_get_eligible_leads(p_limit => 10) x;
  PERFORM pg_temp.has_cols('cold_sms_get_eligible_leads', r, ARRAY['id','contact_name','email','phone','company_name','location',
    'cold_sms_status','cold_sms_current_step','cold_sms_next_at','cold_sms_lock','cold_sms_messages_sent','cold_sms_replied',
    'conversation','mqlLeadNewOrExisting','hubspot_contact_vid']);
  ASSERT cold_sms_lock_lead(p_lead_id => c), 'first lock';
  ASSERT NOT cold_sms_lock_lead(p_lead_id => c), 'second lock succeeded';
  ASSERT (SELECT count(*) FROM cold_sms_get_eligible_leads(p_limit => 10)) = 0, 'locked lead listed';
  PERFORM cold_sms_unlock_lead(p_lead_id => c);

  conv := cold_sms_get_or_create_conversation(p_lead_id => c);
  ASSERT conv = cold_sms_get_or_create_conversation(p_lead_id => c), 'conversation reused';
  PERFORM cold_sms_append_conversation(p_conversation_id => conv, p_is_first => true, p_direction => 'Sent', p_text => 'one');
  PERFORM cold_sms_append_conversation(p_conversation_id => conv, p_is_first => false, p_direction => 'Received', p_text => 'two');
  ASSERT (SELECT all_messages_content LIKE '%one%two%' FROM conversations WHERE id = conv), 'cold transcript';
  PERFORM cold_sms_insert_message(p_lead_id => c, p_conversation_id => conv, p_last_text => 'one', p_full_text => 'one', p_telnyx_id => 'm-1');
  PERFORM cold_sms_log_attempt(p_lead_id => c, p_step => 1, p_key => 'sms_1', p_status => 'sent', p_sub_idx => NULL, p_text => 'one', p_telnyx_id => 'm-1', p_error => NULL);
  PERFORM cold_sms_advance_plan(p_lead_id => c, p_next_step => 1, p_next_at => now() + interval '48 hours');
  ASSERT NOT cold_sms_lock_lead(p_lead_id => c), 'lead not yet due was locked';
  PERFORM cold_sms_update_reply_fields(p_lead_id => c, p_reply_text => 'two');
  PERFORM cold_sms_set_chatback_followup_active(p_lead_id => c);
  PERFORM cold_sms_increment_chatback_followup(p_lead_id => c, p_follow_count => 1, p_is_last => false);
  ASSERT (SELECT cold_sms_chatback_followup_active AND cold_sms_chatback_followup_count = 1 AND cold_sms_replied
          AND cold_sms_messages_sent = 1 AND cold_sms_current_step = 1 FROM leads WHERE id = c), 'cold state';
  PERFORM cold_sms_deactivate_chatback_followup(p_lead_id => c);
  PERFORM cold_sms_upsert_analytics(p_date => current_date, p_messages_sent => 1, p_replies => 0, p_interested => 0);
  PERFORM cold_sms_upsert_analytics(p_date => current_date, p_messages_sent => 0, p_replies => 1, p_interested => 1);
  PERFORM cold_email_mark_replied(p_lead_id => c, p_eaccount => NULL, p_reply_uuid => 'r-1', p_reply_text => 'hello');
  PERFORM cold_sms_complete_lead(p_lead_id => c);
  ASSERT (SELECT cold_sms_status = 'completed' AND cold_email_replies_count = 1 FROM leads WHERE id = c), 'cold complete';
  PERFORM cold_sms_opt_out_lead(p_lead_id => c);
  ASSERT (SELECT cold_sms_status = 'opted_out' AND outreach_status = 'opted_out' FROM leads WHERE id = c), 'opt out';

  PERFORM cold_log_event(p_lead_id => c, p_lead_email => 'three@example.com', p_event_type => 'sms_outbound_sent',
    p_channel => 'sms', p_direction => 'outbound', p_status => 'success', p_step_key => 'sms_1', p_tonality => NULL,
    p_message_text => 'one', p_ai_prompt => NULL, p_ai_response_raw => NULL, p_http_method => 'POST',
    p_http_endpoint => '/x', p_http_request_body => '{"a":1}', p_http_response_status => 200,
    p_http_response_body => '{"b":2}', p_error_message => NULL, p_metadata => '{"c":3}');
  ASSERT (SELECT count(*) FROM cold_leads_logs) = 1, 'cold log';
END;
$$;

-- No show follow ups ----------------------------------------------------------
INSERT INTO no_show_followups (lead_id, followup_plan)
VALUES ('00000000-0000-0000-0000-00000000000d', jsonb_build_object('full_schedule', jsonb_build_array(
  jsonb_build_object('step', 1, 'day', 1, 'action', 'call', 'scheduled_at_local', now() - interval '2 hours'),
  jsonb_build_object('step', 2, 'day', 1, 'action', 'sms',  'scheduled_at_local', now() - interval '1 hour'),
  jsonb_build_object('step', 3, 'day', 2, 'action', 'call', 'scheduled_at_local', now() + interval '1 day'))));

DO $$
DECLARE
  r jsonb;
  cols text[] := ARRAY['row_id','l_id','c_id','s_no','d_no','a_type','t_tz'];
BEGIN
  ASSERT (SELECT count(*) FROM get_due_no_show_followups_sms()) = 0, 'step 2 offered before step 1';
  SELECT to_jsonb(x) INTO r FROM get_due_no_show_followups_call() x;
  PERFORM pg_temp.has_cols('get_due_no_show_followups_call', r, cols);
  ASSERT (r->>'s_no')::int = 1, 'call step';
  ASSERT (SELECT count(*) FROM get_due_no_show_followups_call()) = 0, 'call step handed out twice';
  SELECT to_jsonb(x) INTO r FROM get_due_no_show_followups_sms() x;
  PERFORM pg_temp.has_cols('get_due_no_show_followups_sms', r, cols);
  ASSERT (r->>'s_no')::int = 2, 'sms step';
  ASSERT (SELECT count(*) FROM get_due_no_show_followups_call()) = 0, 'future step offered';
END;
$$;

-- Closed lost -----------------------------------------------------------------
DO $$
DECLARE
  b uuid := '00000000-0000-0000-0000-00000000000b';
  r jsonb;
BEGIN
  SELECT to_jsonb(x) INTO r FROM cl_get_eligible_leads(p_limit => 10) x;
  PERFORM pg_temp.has_cols('cl_get_eligible_leads', r, ARRAY['lead_id','contact_name','phone','email','company_name',
    'hubspot_contact_vid','hubspot_contact_summary','next_outreach_json','outreach_plan','cl_deal_lost_reason','cl_deal_name',
    'cl_last_name','cl_close_date','cl_rep_name','cl_latest_traffic_source','lead_campaign_type']);
  ASSERT r->>'lead_id' = b::text AND r->'next_outreach_json'->>'action' = 'call_1', 'closed lost row';
  ASSERT (SELECT count(*) FROM cl_get_eligible_leads(p_limit => 10)) = 0, 'closed lost lead handed out twice';
  PERFORM cl_unlock_lead(p_lead_id => b);
  PERFORM cl_advance_lead(p_lead_id => b, p_next_outreach_json => '{"step":2,"action":"text_1"}', p_next_outreach_at => now() + interval '1 day');
  ASSERT (SELECT next_outreach_json::jsonb->>'action' = 'text_1' AND NOT outreach_lock FROM leads WHERE id = b), 'closed lost advance';
  PERFORM cl_complete_lead(p_lead_id => b);
  ASSERT (SELECT outreach_status = 'completed' FROM leads WHERE id = b), 'closed lost complete';
  PERFORM cl_skip_lead(p_lead_id => b);
  ASSERT (SELECT outreach_status = 'skipped' FROM leads WHERE id = b), 'closed lost skip';
END;
$$;

-- anon and authenticated must be refused --------------------------------------
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM emergency_pause_leads();
    RAISE EXCEPTION 'anon executed a function';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM leads;
    RAISE EXCEPTION 'anon read leads';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM mql_get_lead_detail(p_lead_id => '00000000-0000-0000-0000-00000000000a');
    RAISE EXCEPTION 'authenticated executed a function';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

ROLLBACK;
\echo 'SMOKE TEST PASSED'
