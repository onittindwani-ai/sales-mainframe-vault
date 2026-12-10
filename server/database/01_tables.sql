-- 01_tables.sql
-- Tables, indexes and triggers. Rebuilt from the application code, not exported
-- from a live database. Safe to run again.

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Leads and conversations ------------------------------------------------------

CREATE TABLE IF NOT EXISTS leads (
  id                                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at                          timestamptz NOT NULL DEFAULT now(),
  updated_at                          timestamptz NOT NULL DEFAULT now(),

  -- identity
  contact_name                        text,
  email                               text,
  phone                               text,
  personal_phone_number               text,
  company_name                        text,
  website                             text,
  location                            text,
  "exactLocationToUseForSms"          text,
  "type of lead"                      text,   -- 'closedLostHubspotList' marks a closed lost lead
  "mqlLeadNewOrExisting"              text,   -- 'new' or 'existing'; NULL for cold leads
  lead_type                           text,
  lead_campaign_type                  text,
  leadlist_used                       text,

  -- cadence state
  outreach_plan                       jsonb,  -- {"full_schedule": [{"step","action","scheduled_at_local"}]}
  next_outreach_json                  text,   -- one schedule entry, as a JSON string
  next_outreach_at                    timestamptz,
  last_outreach_at                    timestamptz,
  outreach_status                     text,
  outreach_lock                       boolean NOT NULL DEFAULT false,
  outreach_paused                     boolean NOT NULL DEFAULT false,
  outreach_paused_at                  timestamptz,
  mql_server_status                   text,
  mql_current_step                    text,
  mql_completed_at                    timestamptz,
  mql_last_error                      text,
  status                              text,
  error_details                       text,
  processing_count                    integer NOT NULL DEFAULT 0,

  -- CRM
  hubspot_contact_vid                 text,
  hubspot_contact_url                 text,
  "hubspotContactSummary"             text,

  -- calls
  voice_used                          text,
  ultravox_call_id                    text,
  first_call_or_second                integer DEFAULT 1,
  first_call_sent_or_not              boolean DEFAULT false,
  first_call_sent_at                  timestamptz,
  all_calls_sent_timestamps           jsonb,  -- [{"label","timestamp"}]
  all_call_data                       text,
  last_called_at                      text,   -- written as a locale formatted string
  call_summary                        text,
  followup_call_human_pickup_detected boolean DEFAULT false,
  followup_lock                       boolean DEFAULT false,
  followup_attempt_count              integer DEFAULT 0,
  followup_callback_requested_at      timestamptz,
  next_followup_at                    timestamptz,
  last_followup_reason                text,

  -- SMS
  last_sms_sent                       timestamptz,
  sms_messages_sent                   text,
  sms_replied_to_or_not               boolean DEFAULT false,
  last_sms_reply_received_text        text,
  last_message_replied_to             text,
  followup_attempt_count_sms          integer DEFAULT 0,
  followup_human_pickup_detected_sms  boolean DEFAULT false,
  appt_sms_24h_sent_at                timestamptz,
  appt_sms_2h_sent_at                 timestamptz,

  -- email
  instantly_lead_id                   text,
  instantly_campaign_id               text,
  email_eaccount                      text,
  email_replied_to                    boolean DEFAULT false,
  replied_to_emails_count             integer DEFAULT 0,
  cold_email_replies_count            integer DEFAULT 0,
  last_reply_from_lead                text,

  -- appointments
  appointment_booked_for              text,   -- human readable time
  appointment_booked_for_hubspot_tz   timestamptz,
  attempted_to_book_appointment_for   text,
  appointment_booked_email_to_send_invites_to text,
  appointment_noshow_followup_sequence_active boolean DEFAULT false,
  hubspot_meeting_id                  text,
  hubspot_meeting_link                text,
  hubspot_meeting_calendar_event_id   text,
  cal_com_booking_uid                 text,
  hubspot_appointment_booking_failed_error_details text,

  -- booking link
  booking_link_sent                   boolean DEFAULT false,
  booking_link_sent_at                timestamptz,
  booking_link_channel                text,
  booking_follow_up_count             integer NOT NULL DEFAULT 0,
  booking_last_follow_up_at           timestamptz,
  booking_deactivated                 boolean NOT NULL DEFAULT false,
  hubspot_poll_done                   boolean DEFAULT false,

  -- chatback follow up
  chatback_followup_active            boolean DEFAULT false,
  chatback_followup_count             integer DEFAULT 0,
  chatback_followup_channel           text,
  chatback_last_outbound_at           timestamptz,
  chatback_last_followup_at           timestamptz,
  chatback_reply_uuid                 text,
  chatback_reply_eaccount             text,

  -- closed lost
  cl_deal_lost_reason                 text,
  cl_deal_name                        text,
  cl_last_name                        text,
  cl_close_date                       text,
  cl_rep_name                         text,
  cl_latest_traffic_source            text,
  cl_chatback_followup_active         boolean DEFAULT false,
  cl_chatback_followup_count          integer DEFAULT 0,
  cl_chatback_last_outbound_at        timestamptz,

  -- no show chatback
  ns_chatback_followup_active         boolean DEFAULT false,
  ns_chatback_followup_count          integer DEFAULT 0,
  ns_chatback_last_outbound_at        timestamptz,
  ns_chatback_last_followup_at        timestamptz,

  -- cold SMS
  cold_sms_status                     text,   -- 'active', 'completed' or 'opted_out'
  cold_sms_current_step               integer NOT NULL DEFAULT 0,
  cold_sms_next_at                    timestamptz,
  cold_sms_lock                       boolean NOT NULL DEFAULT false,
  cold_sms_replied                    boolean NOT NULL DEFAULT false,
  cold_sms_messages_sent              integer NOT NULL DEFAULT 0,
  cold_sms_chatback_followup_active   boolean DEFAULT false,
  cold_sms_chatback_followup_count    integer DEFAULT 0,
  cold_sms_chatback_last_outbound_at  timestamptz,

  conversation                        uuid    -- foreign key added below
);

CREATE INDEX IF NOT EXISTS leads_email_idx               ON leads (email);
CREATE INDEX IF NOT EXISTS leads_phone_idx               ON leads (phone);
CREATE INDEX IF NOT EXISTS leads_hubspot_contact_vid_idx ON leads (hubspot_contact_vid);
CREATE INDEX IF NOT EXISTS leads_outreach_due_idx        ON leads (outreach_status, next_outreach_at);
CREATE INDEX IF NOT EXISTS leads_cold_sms_due_idx        ON leads (cold_sms_status, cold_sms_next_at);

CREATE TABLE IF NOT EXISTS conversations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead                 uuid REFERENCES leads(id) ON DELETE CASCADE,
  conversation_type    text,
  all_messages_content text,
  call_transcript      text,
  call_summary         text,
  audio_file_url       text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_at_date      date,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_at_date      date
);

CREATE INDEX IF NOT EXISTS conversations_lead_idx ON conversations (lead, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_conversation_fkey') THEN
    ALTER TABLE leads ADD CONSTRAINT leads_conversation_fkey
      FOREIGN KEY (conversation) REFERENCES conversations(id) ON DELETE SET NULL;
  END IF;
END;
$$;

-- Structured chat threads used by the AI reply services.
CREATE TABLE IF NOT EXISTS mql_conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id    uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  channel    text NOT NULL,
  messages   jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{"role","content","timestamp"}]
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lead_id, channel)
);

-- Calls ------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS calls_data (
  id                                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at                          timestamptz NOT NULL DEFAULT now(),
  created_at_date                     text,   -- written as MM/DD/YYYY by one webhook and YYYY-MM-DD by another
  call_id                             text,
  lead_id                             text,   -- text, because the call log search uses ILIKE on it
  conversation_id                     uuid REFERENCES conversations(id) ON DELETE SET NULL,
  call_status                         text,
  lead_final_status                   text,
  call_transcript                     text,
  call_summary                        text,
  call_recording_url                  text,
  called_time                         timestamptz,
  call_made_at                        text,   -- written both as ISO and as a locale string
  total_duration_seconds              numeric,
  cost_to_show_in_cents               numeric,
  lead_phone_number                   text,
  first_call_or_second                integer,
  call_type_normal_or_followup        text,
  all_call_data                       text,
  followup_call_at                    timestamptz,
  followup_call_human_pickup_detected boolean,
  followup_reason                     text
);

CREATE INDEX IF NOT EXISTS calls_data_call_id_idx    ON calls_data (call_id);
CREATE INDEX IF NOT EXISTS calls_data_lead_id_idx    ON calls_data (lead_id);
CREATE INDEX IF NOT EXISTS calls_data_created_at_idx ON calls_data (created_at DESC);

CREATE TABLE IF NOT EXISTS call_analytics (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  call_id               text,
  call_status           text,
  call_duration_seconds numeric,
  appointment_booked    boolean DEFAULT false,
  voicemail_left        boolean DEFAULT false
);

CREATE INDEX IF NOT EXISTS call_analytics_call_id_idx ON call_analytics (call_id);

-- Daily counters ---------------------------------------------------------------

CREATE TABLE IF NOT EXISTS call_daily_stats (
  stat_date                  date PRIMARY KEY,
  calls_sent                 integer NOT NULL DEFAULT 0,
  calls_picked_up            integer NOT NULL DEFAULT 0,
  not_picked_up              integer NOT NULL DEFAULT 0,
  voicemails                 integer NOT NULL DEFAULT 0,
  interested                 integer NOT NULL DEFAULT 0,
  offer_rejected             integer NOT NULL DEFAULT 0,
  requested_callback         integer NOT NULL DEFAULT 0,
  sent_info_email            integer NOT NULL DEFAULT 0,
  incorrect_contact_info     integer NOT NULL DEFAULT 0,
  appointments_booked        integer NOT NULL DEFAULT 0,
  appointment_booking_failed integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sms_daily_stats (
  stat_date           date PRIMARY KEY,
  messages_sent       integer NOT NULL DEFAULT 0,
  messages_replied_to integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS email_daily_stats (
  stat_date   date PRIMARY KEY,
  emails_sent integer NOT NULL DEFAULT 0,
  replied     integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cold_sms_daily_stats (
  stat_date     date PRIMARY KEY,
  messages_sent integer NOT NULL DEFAULT 0,
  replies       integer NOT NULL DEFAULT 0,
  interested    integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cold_email_daily_stats (
  stat_date           date PRIMARY KEY,
  emails_sent         integer NOT NULL DEFAULT 0,
  replies             integer NOT NULL DEFAULT 0,
  interested          integer NOT NULL DEFAULT 0,
  appointments_booked integer NOT NULL DEFAULT 0
);

-- Templates, cadences and prompts ----------------------------------------------

CREATE TABLE IF NOT EXISTS mql_sms_sequences (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_key     text UNIQUE NOT NULL,
  message_template text NOT NULL,
  is_active        boolean NOT NULL DEFAULT true,
  notes            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Rows email_1..email_7 are sequence steps. Rows with lead_type set map a lead
-- type ('new', 'existing', 'info_request') to an email campaign.
CREATE TABLE IF NOT EXISTS mql_email_sequences (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_key          text UNIQUE NOT NULL,
  lead_type             text UNIQUE,
  instantly_campaign_id text,
  campaign_name         text,
  is_active             boolean NOT NULL DEFAULT true,
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mql_cadence_config (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cadence_name text UNIQUE NOT NULL,
  description  text,
  schedule     jsonb NOT NULL,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mql_ai_prompts (
  type            text PRIMARY KEY,
  prompt_template text NOT NULL,
  description     text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mql_generated_sequences (
  lead_id                 uuid PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  email1_subject          text,
  email1_body             text,
  email2_subject          text,
  email2_body             text,
  email3_subject          text,
  email3_body             text,
  email4_subject          text,
  email4_body             text,
  sms_1                   text,
  sms_2                   text,
  sms_3                   text,
  sms_4                   text,
  sms_5                   text,
  sms_6                   text,
  sms_7                   text,
  email_generation_status text,
  sms_generation_status   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- Outreach logs ----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS mql_outreach_logs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           uuid NOT NULL,
  lead_phone        text,
  lead_email        text,
  lead_name         text,
  action_type       text NOT NULL CHECK (action_type IN ('call', 'sms', 'email')),
  sequence_step     text NOT NULL,
  status            text NOT NULL CHECK (status IN ('sent', 'failed', 'skipped', 'no_answer')),
  ultravox_call_id  text,
  telnyx_message_id text,
  instantly_lead_id text,
  raw_response      jsonb,
  error_message     text,
  triggered_at      timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mql_outreach_logs_lead_id_idx      ON mql_outreach_logs (lead_id);
CREATE INDEX IF NOT EXISTS mql_outreach_logs_triggered_at_idx ON mql_outreach_logs (triggered_at DESC);
CREATE INDEX IF NOT EXISTS mql_outreach_logs_call_id_idx      ON mql_outreach_logs (ultravox_call_id);

CREATE TABLE IF NOT EXISTS mql_outreach_logs_archive (
  LIKE mql_outreach_logs INCLUDING DEFAULTS,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS mql_email_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           uuid REFERENCES leads(id) ON DELETE CASCADE,
  event_type        text NOT NULL,
  email_subject     text,
  email_body        text,
  instantly_lead_id text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mql_email_events_lead_idx ON mql_email_events (lead_id, created_at DESC);

CREATE TABLE IF NOT EXISTS http_request_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  method           text NOT NULL,
  url              text NOT NULL,
  request_headers  jsonb DEFAULT '{}'::jsonb,
  request_body     jsonb,
  request_params   jsonb,
  response_status  integer,
  response_headers jsonb,
  response_body    jsonb,
  duration_ms      integer NOT NULL DEFAULT 0,
  error            text
);

CREATE INDEX IF NOT EXISTS http_request_logs_created_at_idx ON http_request_logs (created_at DESC);

-- Cold outreach ----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cold_sms_sequences (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_key            text UNIQUE NOT NULL,          -- sms_1, sms_2, sms_3
  step_number             integer NOT NULL,
  sub_messages            jsonb NOT NULL DEFAULT '{}'::jsonb, -- {"message_1": "...", ...}
  offset_hours_after_prev integer NOT NULL DEFAULT 72,
  is_active               boolean NOT NULL DEFAULT true,
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cold_sms_messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           uuid REFERENCES leads(id) ON DELETE CASCADE,
  conversation_id   uuid REFERENCES conversations(id) ON DELETE SET NULL,
  last_text         text,
  full_text         text,
  telnyx_message_id text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cold_sms_outreach_logs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id           uuid REFERENCES leads(id) ON DELETE CASCADE,
  step_number       integer,
  step_key          text,
  status            text,
  sub_index         integer,
  message_text      text,
  telnyx_message_id text,
  error_message     text,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cold_sms_outreach_logs_lead_idx ON cold_sms_outreach_logs (lead_id, created_at);

CREATE TABLE IF NOT EXISTS cold_leads_logs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id              uuid,   -- no foreign key: logging must never fail
  lead_email           text,
  event_type           text NOT NULL,
  channel              text,
  direction            text,
  status               text,
  step_key             text,
  tonality             text,
  message_text         text,
  ai_prompt            text,
  ai_response_raw      text,
  http_method          text,
  http_endpoint        text,
  http_request_body    jsonb,
  http_response_status integer,
  http_response_body   jsonb,
  error_message        text,
  metadata             jsonb,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cold_leads_logs_lead_idx ON cold_leads_logs (lead_id, created_at DESC);

-- No show follow ups and appointments ------------------------------------------

-- No code inserts these rows: your own automation creates one per no show lead.
CREATE TABLE IF NOT EXISTS no_show_followups (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id                  uuid REFERENCES leads(id) ON DELETE CASCADE,
  followup_plan            jsonb,  -- response of POST /api/generate-noshow-plan
  timezone                 text,
  status                   text,
  continue_followup_or_not boolean NOT NULL DEFAULT true,
  last_followup_at         timestamptz,
  last_followup_step       integer,
  n8n_noshow_followupcall_sending_execution_id text,
  sms_1                    text,
  sms_2                    text,
  sms_3                    text,
  email1_subject           text,
  email1_body              text,
  email2_subject           text,
  email2_body              text,
  email3_subject           text,
  email3_body              text,
  voicemail_1_text         text,
  voicemail_2_text         text,
  sms_generation_status    text,
  email_generation_status  text,
  sequences_generated_at   timestamptz,
  instantly_enrolled       boolean DEFAULT false,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS no_show_followups_lead_id_idx ON no_show_followups (lead_id);

CREATE TABLE IF NOT EXISTS no_show_ai_prompts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text UNIQUE NOT NULL,
  prompt_template text NOT NULL,
  description     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Written by the external attendance service (APPOINTMENT_WEBHOOK_URL).
CREATE TABLE IF NOT EXISTS appointment_confirmations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id                    uuid REFERENCES leads(id) ON DELETE CASCADE,
  lead_first_name            text,
  lead_last_name             text,
  lead_email                 text,
  lead_timezone              text,
  appointment_at             timestamptz NOT NULL,
  hubspot_meeting_id         text,
  instantly_reminder_sent_at timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS appointment_confirmations_due_idx
  ON appointment_confirmations (appointment_at) WHERE instantly_reminder_sent_at IS NULL;

-- Closed lost ------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS closed_lost_ai_prompts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text UNIQUE NOT NULL,
  prompt_template text NOT NULL,
  description     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS closed_lost_generated_sequences (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id                 uuid UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  email1_subject          text,
  email1_body             text,
  email2_subject          text,
  email2_body             text,
  email3_subject          text,
  email3_body             text,
  email4_subject          text,
  email4_body             text,
  sms_1                   text,
  sms_2                   text,
  sms_3                   text,
  sms_4                   text,
  email_generation_status text DEFAULT 'pending',
  sms_generation_status   text DEFAULT 'pending',
  skip_reason             text,
  instantly_lead_id       text,
  generated_at            timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS closed_lost_outreach_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id       uuid REFERENCES leads(id) ON DELETE CASCADE,
  step_key      text,
  channel       text,
  status        text,
  error_message text,
  metadata      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS closed_lost_outreach_logs_lead_idx    ON closed_lost_outreach_logs (lead_id);
CREATE INDEX IF NOT EXISTS closed_lost_outreach_logs_created_idx ON closed_lost_outreach_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS closed_lost_cadence_config (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cadence_key text UNIQUE NOT NULL,
  schedule    jsonb NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- updated_at triggers ----------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'leads', 'conversations', 'mql_conversations', 'mql_sms_sequences', 'mql_email_sequences',
    'mql_cadence_config', 'mql_ai_prompts', 'mql_generated_sequences', 'cold_sms_sequences',
    'no_show_followups', 'no_show_ai_prompts', 'closed_lost_ai_prompts',
    'closed_lost_generated_sequences', 'closed_lost_cadence_config'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t || '_updated_at', t);
  END LOOP;
END;
$$;

-- Supabase only: public bucket for call recordings (the code stores public URLs).
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('call recordings', 'call recordings', true)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END;
$$;
