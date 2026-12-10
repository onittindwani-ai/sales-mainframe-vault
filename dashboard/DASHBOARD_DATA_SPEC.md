# {BUSINESS_NAME} Dashboard — Complete Data Specification
**Version:** YYYY-MM-DD | **Server:** server.example.com | **DB:** Supabase project `{SUPABASE_PROJECT_REF}`

> **Purpose:** This document is the single source of truth for building and maintaining the {BUSINESS_NAME} campaign dashboard. If you are an AI agent reading this to update the dashboard — follow every section exactly as written. Column names, table names, RPC function names, and data types are all taken directly from the live Supabase schema. Do not guess or rename anything.

---

## TABLE OF CONTENTS

1. [Lead Types — How to Differentiate](#1-lead-types--how-to-differentiate)
2. [Core Tables — Full Schema](#2-core-tables--full-schema)
3. [Analytics Tables — Full Schema](#3-analytics-tables--full-schema)
4. [All RPC Functions — Signatures & Return Values](#4-all-rpc-functions--signatures--return-values)
5. [Dashboard Pages — What to Show & How to Query](#5-dashboard-pages--what-to-show--how-to-query)
6. [Date Filtering — How It Works Per Table](#6-date-filtering--how-it-works-per-table)
7. [Per-Lead Detail View — All Data Sources](#7-per-lead-detail-view--all-data-sources)
8. [Channel-Specific Metrics Pages](#8-channel-specific-metrics-pages)
9. [Conversation & Transcript Display](#9-conversation--transcript-display)
10. [API Endpoints Reference](#10-api-endpoints-reference)

---

## 1. Lead Types — How to Differentiate

All leads live in a single `leads` table. They are differentiated by several columns:

### Column: `"type of lead"` (text, nullable)
> **Note: Column name has a space — always quote it as `"type of lead"` in SQL.**

| Value | Meaning |
|---|---|
| `'mql'` | MQL lead created from HubSpot form fills / inbound interest |
| `'mqlHubspotList'` | MQL lead imported from a HubSpot leadlist batch |
| `'cold'` | Cold outreach lead (older classification) |
| `null` | Unknown / unclassified |

### Column: `mqlLeadNewOrExisting` (USER-DEFINED enum, nullable)
Only set for MQL leads. Values: `'new'` or `'existing'`

| Value | Cadence | Emails | SMS |
|---|---|---|---|
| `'new'` | 9 days | 3 emails | Up to 3 SMS |
| `'existing'` | 10 days | 4 emails | Up to 3 SMS |

### Column: `campaign` (text, default: `'primary_campaign'`)
All leads in this system have `campaign = 'primary_campaign'`. This field exists for future multi-campaign support.

### Column: `cold_sms_status` (text, default: `'pending'`)
Identifies cold SMS outreach pipeline participation:
- `'pending'` → Not yet started on cold SMS sequence
- `'active'` → Currently in cold SMS sequence
- `'completed'` → Finished cold SMS sequence
- `'opted_out'` → Opted out of SMS

### Column: `cold_email_replied_to` (boolean, default: `false`)
True when a lead has replied to a cold email from Instantly.

### Column: `outreach_status` (text, default: `'active'`)
MQL-server pipeline status:
- `'active'` → In the 4-week MQL cadence
- `'completed'` → All 21 steps done

---

### HOW TO IDENTIFY EACH LEAD CATEGORY IN QUERIES

**MQL Leads (in active 4-week cadence):**
```sql
WHERE "type of lead" IN ('mql', 'mqlHubspotList')
  AND outreach_plan IS NOT NULL
  AND outreach_plan != '{}'::jsonb
```

**MQL New vs Existing:**
```sql
WHERE "type of lead" IN ('mql', 'mqlHubspotList')
  AND "mqlLeadNewOrExisting" = 'new'   -- or 'existing'
```

**Cold SMS Leads (active in sequence):**
```sql
WHERE cold_sms_status IN ('active', 'completed')
```

**Cold Email Leads (tracked via Instantly):**
```sql
WHERE cold_email_replied_to = true
   OR cold_email_replies_count > 0
```

**All Leads With Any Outreach Activity:**
```sql
WHERE "type of lead" IN ('mql', 'mqlHubspotList')
   OR cold_sms_status != 'pending'
   OR cold_email_replied_to = true
```

---

## 2. Core Tables — Full Schema

### 2.1 `leads` table
Primary table. All leads from all campaigns live here.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Primary key |
| `contact_name` | text | Full name |
| `email` | text | Email address |
| `phone` | text | Primary phone (older field) |
| `personal_phone_number` | text | Phone used for calls/SMS by outreach server |
| `work_number` | text | Work phone |
| `company_name` | text | Company/{CUSTOMER_TYPE} name |
| `location` | text | Location string |
| `city` | text | City |
| `state` | text | State |
| `country` | text | Country |
| `website` | text | Website URL |
| `industry` | text | Industry |
| `job_title` | text | Job title |
| `linkedin` | text | LinkedIn URL |
| `"type of lead"` | text | Lead classification — see Section 1 |
| `campaign` | text | Always 'primary_campaign' |
| `major_icp_type` | text | ICP bucket |
| `lead_industry_type` | text | Default: '{INDUSTRY}' |
| `status` | text | Current status string (set by call analysis outcomes) |
| `mqlLeadNewOrExisting` | enum | 'new' or 'existing' — only for MQL leads |
| `closedLostLeadNewOrExisting` | enum | Similar but for closed-lost leads |
| **MQL Outreach Scheduler** | | |
| `outreach_plan` | jsonb | Full 4-week schedule as JSON |
| `next_outreach_json` | text | Current step as JSON string |
| `next_outreach_at` | timestamptz | When next action should fire |
| `last_outreach_at` | timestamptz | When last action fired |
| `outreach_status` | text | 'active' or 'completed' |
| `outreach_lock` | boolean | True while being processed (prevents duplicate processing) |
| `mql_server_status` | text | Internal state label |
| `mql_current_step` | text | e.g. 'call_1', 'text_3', 'email_2' |
| `mql_completed_at` | timestamptz | When all 21 steps finished |
| `mql_last_error` | text | Last error from scheduler |
| `mql_total_touch_count` | integer | Total touchpoints executed |
| `outreach_plan_generated_at_local` | timestamptz | When plan was generated |
| **Call Tracking** | | |
| `called_or_not` | boolean | Has been called at all |
| `first_call_sent_or_not` | boolean | First call sent |
| `first_call_sent_at` | timestamptz | First call timestamp |
| `first_call_or_second` | numeric | 0=not called, 1=first call done, 2=double-dialed |
| `all_calls_sent_timestamps` | text | Stringified array of all call timestamps |
| `last_called_at` | text | Last call timestamp |
| `call_summary` | text | Summary from last call analysis |
| `call_id` | text | Last call ID (Ultravox) |
| `voice_used` | text | Voice used for calls (e.g. 'Ava') |
| `n8n_call_sending_execution_id` | text | n8n execution ID |
| `n8n_call_analysis_execution_id` | text | n8n analysis execution ID |
| **SMS Tracking** | | |
| `sms_messages_sent` | text | Count or list of SMS sent |
| `last_sms_sent` | text | Last SMS content or timestamp |
| `last_sms_sent_number` | text | Number SMS was sent to |
| `sms_replied_to_or_not` | boolean | Has lead replied to SMS |
| `last_sms_reply_received_text` | text | Last inbound SMS text |
| `last_message_replied_to` | text | Which message was replied to |
| `last_message_sent_by_ai` | text | Last AI-sent SMS content |
| `messaged_or_not` | text | Whether lead has been messaged |
| `all_replied_to_messages` | text | All reply history |
| `sms_variation_used` | text | Which SMS variation was used |
| `sms_analytics_id` | text | FK to sms_analytics |
| `n8n_send_sms_execution_id` | text | n8n execution ID |
| `n8n_sms_chat_back_and_forth_all_execution_ids` | text | All chatback execution IDs |
| **Email Tracking** | | |
| `email_sequence_started` | boolean | Email sequence has started |
| `email_sent` | boolean | An email has been sent |
| `email_opened` | boolean | An email has been opened |
| `email_opened_count` | numeric | How many times emails opened |
| `email_replied_to` | boolean | Has replied to MQL email |
| `replied_to_emails_count` | numeric | How many email replies |
| `last_reply_from_lead` | text | Last email reply text |
| `replied_to_email_or_not` | boolean | Boolean check field |
| `last_email_sent_step` | text | e.g. 'email_1' |
| `last_email_sent_variant` | text | Variant used |
| `last_email_sent_subject` | text | Subject of last sent email |
| `last_email_sent_body` | text | Body of last sent email |
| `last_email_opened_step` | text | Which step email was opened |
| `last_email_opened_variant` | text | Variant when opened |
| `eaccount_used_to_contact_them` | text | Instantly eaccount used |
| `instantly_lead_id` | text | Instantly.ai internal lead ID |
| `instantly_campaign_id` | text | Instantly campaign ID |
| `instantly_workspace_id` | text | Instantly workspace ID |
| `reoon_email_verification` | text | Email validity: 'invalid' etc. |
| **Appointment / Booking** | | |
| `appointment_booked_for` | text | Appointment datetime ({BUSINESS_TIMEZONE} text) |
| `appointment_booked_for_hubspot_tz` | timestamptz | Appointment in HubSpot timezone |
| `attempted_to_book_appointment_for` | text | Attempted booking datetime |
| `hubspot_meeting_link` | text | Google Meet / HubSpot meeting URL |
| `hubspot_meeting_id` | text | HubSpot meeting object ID |
| `hubspot_meeting_calendar_event_id` | text | Google Calendar event ID |
| `hubspot_appointment_booking_failed_error_details` | text | Error details if booking failed |
| `appointment_booked_email_to_send_invites_to` | text | Email for calendar invite |
| `appointment_noshow_followup_sequence_active` | boolean | No-show followup is running |
| **HubSpot CRM** | | |
| `hubspot_contact_vid` | text | HubSpot contact VID |
| `hubspot_contact_url` | text | HubSpot contact URL |
| `hubspotContactSummary` | text | AI-generated CRM summary |
| `hubspot_mql_segment_leadlist_completeInfo` | text | Full HubSpot segment info |
| **Followup Calls (post-booking)** | | |
| `followup_plan` | jsonb | Followup call schedule |
| `last_followup_at` | timestamptz | Last followup call |
| `next_followup_at` | timestamptz | Next followup call |
| `followup_lock` | boolean | Followup processing lock |
| `followup_owner` | text | Who owns the followup |
| `followup_attempt_count` | numeric | Number of followup call attempts |
| `last_followup_reason` | text | Why followup was triggered |
| `last_followup_call_at` | timestamptz | Last followup call time |
| `next_followup_due_at` | timestamptz | Next followup due |
| `followup_call_human_pickup_detected` | boolean | Human picked up on followup |
| `followup_callback_requested_at` | timestamptz | Callback was requested |
| `last_followup_step_call` | integer | Last call followup step number |
| **Followup SMS** | | |
| `followup_attempt_count_sms` | integer | SMS followup attempts |
| `last_followup_at_sms` | timestamptz | Last SMS followup |
| `next_followup_at_sms` | timestamptz | Next SMS followup |
| `followup_human_pickup_detected_sms` | boolean | Human detected in SMS |
| `last_followup_step_sms` | integer | Last SMS followup step |
| **Booking Link Tracker** | | |
| `booking_link_sent` | boolean | Booking link sent to lead |
| `booking_link_sent_at` | timestamptz | When link was sent |
| `booking_follow_up_count` | integer | How many booking followups sent |
| `booking_last_follow_up_at` | timestamptz | Last booking followup |
| `booking_deactivated` | boolean | Booking flow deactivated |
| `booking_link_channel` | text | 'email' or 'sms' |
| `hubspot_poll_done` | boolean | HubSpot poll completed |
| **Chatback Followup (MQL)** | | |
| `chatback_followup_active` | boolean | AI chatback is active |
| `chatback_last_outbound_at` | timestamptz | Last AI chatback message |
| `chatback_followup_count` | integer | How many chatback rounds |
| `chatback_last_followup_at` | timestamptz | Last chatback followup time |
| `chatback_followup_channel` | text | 'email' or 'sms' |
| `chatback_reply_uuid` | text | Instantly reply UUID |
| `chatback_reply_eaccount` | text | Instantly eaccount for chatback |
| **Cold SMS Pipeline** | | |
| `cold_sms_status` | text | 'pending'/'active'/'completed'/'opted_out' |
| `cold_sms_current_step` | integer | Current step number (0-based) |
| `cold_sms_next_at` | timestamptz | When next cold SMS fires |
| `cold_sms_lock` | boolean | Cold SMS processing lock |
| `cold_sms_completed_at` | timestamptz | When cold SMS sequence finished |
| `cold_sms_last_error` | text | Last cold SMS error |
| `cold_sms_messages_sent` | integer | How many cold SMS sent |
| `cold_sms_last_sent_at` | timestamptz | Last cold SMS sent time |
| `cold_sms_replied` | boolean | Has replied to cold SMS |
| `cold_sms_last_reply_text` | text | Last inbound cold SMS reply |
| `cold_sms_last_reply_at` | timestamptz | When last cold SMS reply arrived |
| **Cold SMS Chatback** | | |
| `cold_sms_chatback_followup_active` | boolean | Cold SMS chatback is active |
| `cold_sms_chatback_last_outbound_at` | timestamptz | Last cold SMS chatback |
| `cold_sms_chatback_followup_count` | integer | Cold SMS chatback rounds |
| `cold_sms_chatback_last_followup_at` | timestamptz | Last cold SMS chatback time |
| **Cold Email Tracking** | | |
| `cold_email_replied_to` | boolean | Has replied to cold email |
| `cold_email_reply_eaccount` | text | Instantly eaccount of cold reply |
| `cold_email_reply_uuid` | text | Instantly reply UUID |
| `cold_email_last_reply_text` | text | Last cold email reply text |
| `cold_email_replies_count` | integer | How many cold email replies |
| **Misc** | | |
| `previous_or_not` | text | Default: 'previous' |
| `all_workflows_and_execution_details` | text | All n8n execution IDs |
| `all_updates_made_rag_agents` | text | RAG agent update log |
| `leadlist_used` | text | Which leadlist this came from |
| `leadlist_row_id` | text | Row ID in the leadlist |
| `google_maps_url` | text | Google Maps listing |
| `opening_hours` | text | Business hours |
| `kgmid` | text | Google Knowledge Graph ID |
| `exactLocationToUseForSms` | text | Formatted location for SMS |
| `priceToUseForSms` | text | Formatted price for SMS |
| `reprocessed_or_not` | boolean | Whether lead was reprocessed |
| `number_of_times_processed` | numeric | Times processed by n8n |
| `platformUsedToScrapeLead` | text | Scraping source |
| `error_details` | text | General error details |
| `calling_prompt_used` | text | Which call prompt was used |
| `company_short_description` | text | Short company bio |
| `retell_ai_agent_id` | text | Retell AI agent (legacy) |
| `n8n_call_analysis_execution_id` | text | n8n analysis execution |
| `conversation` | text | Legacy conversation field |
| `"all call data"` | text | Legacy all call data (has space) |
| `created_at` | timestamptz | Row creation time |
| `updated_at` | timestamptz | Row last update time |
| `created_at_date` | date | Date-only version of created_at |
| `updated_at_date` | date | Date-only version of updated_at |

---

### 2.2 `conversations` table
Stores call transcripts, email content, and SMS message history.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Primary key |
| `lead` | text | Lead email or ID (string reference) |
| `conversation_type` | text | 'call', 'email', 'sms', etc. |
| `audio_file_url` | text | Call recording URL |
| `call_transcript` | text | Full call transcript text |
| `call_summary` | text | AI-generated call summary |
| `email_content` | text | Email body content |
| `all_messages_content` | text | All SMS messages (appended as conversation) |
| `email_events` | jsonb | Array of email events from Instantly (sent, opened, clicked) |
| `first_message_sent` | text | First SMS body sent |
| `second_message_sent` | text | Second SMS body sent |
| `third_message_sent` | text | Third SMS body sent |
| `created_at` | timestamptz | Row creation |
| `updated_at` | timestamptz | Row last update |
| `created_at_date` | date | Date-only of created_at |
| `updated_at_date` | date | Date-only of updated_at |

**How to link to leads:** Join via `conversations.lead = leads.email` OR via separate RPC functions that accept `lead_id`.

**`email_events` JSONB structure:**
```json
[
  {
    "type": "email_sent" | "email_opened" | "email_link_clicked",
    "timestamp": "ISO8601 string",
    "campaign_id": "string",
    "email_subject": "string",
    "step": "email_1" | "email_2" | "email_3" | "email_4"
  }
]
```

---

### 2.3 `calls_data` table
One row per call made. Created by the n8n call analysis workflow AND the TypeScript server's cold call analysis webhook.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Primary key |
| `call_id` | text | Ultravox call UUID |
| `lead_id` | text | Lead UUID (text, not FK — always cast to uuid for joins) |
| `conversation_id` | text | Conversation row ID |
| `called_time` | text | Formatted time e.g. "09:15 AM" (ET) |
| `call_made_at` | text | ISO timestamp of when call was placed |
| `call_status` | text | Outcome: 'Not Picked Up', 'Voicemail', 'Interested', 'Rejected', 'Requested Callback for [date]', 'Email Information', 'Not Right Person', 'Appointment Booked', 'Call Sent' |
| `call_transcript` | text | Full transcript |
| `call_summary` | text | AI-generated summary |
| `total_duration_seconds` | numeric | Call duration in seconds |
| `combined_cost_cents` | text | Combined cost in cents |
| `actual_cost_in_cents` | text | Actual cost in cents |
| `cost_to_show_in_cents` | text | Display cost in cents |
| `first_call_or_second` | numeric | 1 = first call, 2 = double-dial |
| `call_type_normal_or_followup` | text | 'normal' or 'followup' |
| `followup_reason` | text | Why followup was placed |
| `followup_call_at` | timestamptz | When followup call was made |
| `followup_call_human_pickup_detected` | boolean | Human detected on followup |
| `lead_phone_number` | text | Phone number called |
| `call_recording_url` | text | Recording URL |
| `retell_agent_id` | text | Agent used (legacy Retell field) |
| `n8n_call_analysis_id` | text | n8n analysis execution ID |
| `all_call_data` | text | Raw JSON of all call data |
| `lead_final_status` | USER-DEFINED enum | Current outcome status enum |
| `lead_final_status_updated_at` | timestamptz | When status was last set |
| `created_at` | timestamptz | Row creation |
| `created_at_date` | date | Date-only |
| `updated_at` | timestamptz | Row last update |

**`lead_final_status` enum values:** `'Call Sent'`, `'Not Picked Up'`, `'Voicemail'`, `'Interested'`, `'Rejected'`, `'Requested Callback'`, `'Email Information'`, `'Not Right Person'`, `'Appointment Booked'`

---

### 2.4 `mql_outreach_logs` table
One row per outreach attempt from the MQL TypeScript server. Most reliable source for MQL-server activity.

| Column | Type | Indexed | Notes |
|---|---|---|---|
| `id` | uuid PK | PK | |
| `lead_id` | uuid NOT NULL | Yes | FK to leads.id |
| `lead_phone` | text | | Phone at time of send |
| `lead_email` | text | | Email at time of send |
| `lead_name` | text | | Name at time of send |
| `action_type` | text NOT NULL | Yes | `'call'`, `'sms'`, `'email'` |
| `sequence_step` | text NOT NULL | | `'call_1'`, `'text_3'`, `'email_2'`, etc. |
| `status` | text NOT NULL | Yes | `'sent'`, `'failed'`, `'skipped'`, `'no_answer'` |
| `ultravox_call_id` | text | | Ultravox call UUID |
| `telnyx_message_id` | text | | Telnyx message ID |
| `instantly_lead_id` | text | | Instantly lead ID |
| `raw_response` | jsonb | | Raw API response |
| `error_message` | text | | Error details if failed |
| `triggered_at` | timestamptz NOT NULL | Yes DESC | When this attempt was triggered |
| `created_at` | timestamptz NOT NULL | | Row creation |

**Filter by date:** `WHERE triggered_at >= 'YYYY-MM-DD'::timestamptz AND triggered_at < 'YYYY-MM-DD'::timestamptz + INTERVAL '1 day'`

---

### 2.5 `mql_generated_sequences` table
AI-generated email and SMS bodies per lead. One row per lead.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `lead_id` | uuid NOT NULL | FK to leads.id |
| `email1_subject` | text | Subject for email_1 (new leads) |
| `email1_body` | text | Body for email_1 |
| `email2_subject` | text | Subject for email_2 |
| `email2_body` | text | Body for email_2 |
| `email3_subject` | text | Subject for email_3 |
| `email3_body` | text | Body for email_3 |
| `email4_subject` | text | Subject for email_4 (existing leads only) |
| `email4_body` | text | Body for email_4 (existing leads only) |
| `sms_1` | text | AI-generated SMS body 1 |
| `sms_2` | text | AI-generated SMS body 2 |
| `sms_3` | text | AI-generated SMS body 3 |
| `sms_4` | text | (Reserved) |
| `sms_5` | text | (Reserved) |
| `sms_6` | text | (Reserved) |
| `sms_7` | text | (Reserved) |
| `email_generation_status` | text | 'pending', 'generated', 'failed' |
| `sms_generation_status` | text | 'pending', 'generated', 'failed' |
| `generated_at` | timestamptz | When AI generation occurred |
| `created_at` | timestamptz | Row creation |
| `updated_at` | timestamptz | Row last update |

---

### 2.6 `mql_sms_sequences` table
Editable SMS templates (text_1 through text_7). One row per sequence key.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `sequence_key` | text UNIQUE | `'text_1'` through `'text_7'` |
| `message_template` | text | Template body (legacy — replaced by AI-generated) |
| `is_active` | boolean | Whether this template is active |
| `notes` | text | Admin notes |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Auto-updated |

---

### 2.7 `mql_email_sequences` table
Maps email steps to Instantly campaign IDs. One row per sequence key.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `sequence_key` | text UNIQUE | `'email_1'` through `'email_7'` |
| `instantly_campaign_id` | text | Instantly.ai campaign ID |
| `campaign_name` | text | Human-readable campaign name |
| `is_active` | boolean | |
| `notes` | text | |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Auto-updated |

---

### 2.8 `mql_cadence_config` table
The 4-week outreach schedule configuration. One row per cadence name.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `cadence_name` | text UNIQUE | `'mql_standard'` |
| `description` | text | Human description |
| `schedule` | jsonb | Full 4-week schedule (see structure below) |
| `is_active` | boolean | |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Auto-updated |

**`schedule` JSONB structure:**
```json
{
  "weeks": [
    {
      "week": 1,
      "days": [
        {
          "day": 1,
          "steps": [
            { "step": 1, "action": "call_1", "offset_minutes": 15, "notes": "Initial call" },
            { "step": 2, "action": "text_1", "offset_minutes": 30, "notes": "Same-day SMS" }
          ]
        }
      ]
    }
  ]
}
```

---

### 2.9 `cold_sms_sequences` table
Templates for cold SMS outreach. One row per step.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `sequence_key` | text NOT NULL | Identifies the step |
| `step_number` | integer NOT NULL | Step order |
| `sub_messages` | jsonb NOT NULL | Map of message variants `{"a": "text...", "b": "text..."}` |
| `offset_hours_after_prev` | integer | Hours to wait after previous step |
| `is_active` | boolean | |
| `notes` | text | |
| `updated_at` | timestamptz | |

---

## 3. Analytics Tables — Full Schema

### 3.1 `call_analytics` table
Aggregated daily call stats. Updated by n8n after each call analysis.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `appointments_booked` | integer | Appointments booked count |
| `"cost in cents"` | integer | Total cost (column name has spaces — quote it) |
| `"duration in minutes"` | integer | Total duration (column name has spaces — quote it) |
| `voicemails` | integer | Voicemail count |
| `calls_picked_up` | integer | Human-answered count |
| `interested` | integer | Interested outcome count |
| `offer_rejected` | integer | Rejected count |
| `calls_sent` | integer | Total calls sent |
| `incorrect_contact_info` | numeric | Wrong number count |
| `requested_callback` | numeric | Callback requested count |
| `sent_info_email` | numeric | Email info sent count |
| `notPickedUp` | numeric | Not picked up count |
| `appointment_booking_failed` | numeric | Failed booking attempts |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |
| `created_at_date` | date | Date of this analytics record |
| `updated_at_date` | date | |

**Filter by date:** `WHERE created_at_date = 'YYYY-MM-DD'::date`
**Date range:** `WHERE created_at_date BETWEEN 'YYYY-MM-DD' AND 'YYYY-MM-DD'`

---

### 3.2 `sms_analytics` table
Aggregated SMS stats. Updated when SMS events occur.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `messages_sent` | integer | Total SMS sent |
| `appointments_booked` | integer | Appointments from SMS |
| `messages_replied_to` | numeric | Reply count |
| `interested` | numeric | Interested leads count |
| `incorrect_contact_info` | numeric | Bad number count |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |
| `created_at_date` | date | Date of record |
| `updated_at_date` | date | |

**Filter by date:** `WHERE created_at_date = 'YYYY-MM-DD'::date`

---

### 3.3 `cold_email_analytics` table
Aggregated cold email stats per day.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `date` | date NOT NULL | Analytics date |
| `emails_sent` | integer | Cold emails sent |
| `replies` | integer | Total replies |
| `interested` | integer | Interested leads |
| `appointments_booked` | integer | Appointments booked |
| `created_at` | timestamptz | |

**Filter by date:** `WHERE date = 'YYYY-MM-DD'::date`
**Date range:** `WHERE date BETWEEN 'YYYY-MM-DD' AND 'YYYY-MM-DD'`

---

## 4. All RPC Functions — Signatures & Return Values

Call all RPC functions via: `supabase.rpc('function_name', { params })`
OR via direct REST: `POST https://YOUR-PROJECT.supabase.co/rest/v1/rpc/function_name`

---

### 4.1 MQL Analytics & Dashboard

#### `mql_get_dashboard_stats(p_lead_type?)`
- **Param:** `p_lead_type` (text, optional) — filter by lead type
- **Returns:**
```json
{
  "active_leads": "42",
  "completed_leads": "18",
  "calls_sent_today": "7",
  "sms_sent_today": "12",
  "emails_sent_today": "3",
  "replies_received": "5",
  "errors_today": "0",
  "total_sent_today": "22"
}
```
> All values are returned as strings — cast to integers in the UI.

#### `mql_get_outreach_analytics_by_type(p_lead_type?)`
- **Param:** `p_lead_type` (text, optional) — `'mql'`, `'cold'`, or omit for all
- **Returns:** Array of daily rows with outreach totals + 30-day daily breakdown:
```json
[
  {
    "date": "YYYY-MM-DD",
    "calls_sent": 0,
    "sms_sent": 0,
    "emails_sent": 0,
    "total_sent": 0,
    "failed": 0,
    "skipped": 0
  }
]
```

#### `mql_get_call_analytics()`
- **Params:** None
- **Returns:** Single row from `call_analytics` with all aggregate counts

#### `mql_get_sms_analytics()`
- **Params:** None
- **Returns:** Single row from `sms_analytics` with all aggregate counts

#### `mql_get_db_email_analytics()`
- **Params:** None
- **Returns:** Email stats computed from `mql_outreach_logs` WHERE `action_type = 'email'`:
```json
{
  "total_emails": "45",
  "sent": "40",
  "failed": "3",
  "skipped": "2"
}
```

---

### 4.2 Lead Queries

#### `mql_get_leads_paginated(p_page, p_limit, p_status?, p_date_from?, p_date_to?, p_search?, p_lead_type?)`
- **Params:**
  - `p_page` (integer) — 1-based page number
  - `p_limit` (integer) — rows per page (max 100)
  - `p_status` (text, optional) — filter by `outreach_status`
  - `p_date_from` (text, optional) — ISO date string
  - `p_date_to` (text, optional) — ISO date string
  - `p_search` (text, optional) — searches contact_name, email, company_name
  - `p_lead_type` (text, optional) — filter by `"type of lead"`
- **Returns:** Array of lead rows, each with `total_count` field:
```json
[
  {
    "id": "uuid",
    "contact_name": "{LEAD_NAME}",
    "email": "{LEAD_EMAIL}",
    "company_name": "{COMPANY_NAME}",
    "status": "Interested",
    "outreach_status": "active",
    "mql_current_step": "call_3",
    "created_at": "YYYY-MM-DDT...",
    "total_count": "N"
  }
]
```

#### `mql_get_lead_detail(p_lead_id)`
- **Param:** `p_lead_id` (uuid)
- **Returns:** Full single lead row (all columns)

#### `mql_get_lead_logs(p_lead_id, p_limit?)`
- **Params:** `p_lead_id` (uuid), `p_limit` (integer, default 50)
- **Returns:** Array of `mql_outreach_logs` rows for this lead

#### `mql_get_lead_conversation(p_lead_id)`
- **Param:** `p_lead_id` (uuid)
- **Returns:** All conversation messages and call/email/SMS history for this lead

#### `mql_get_lead_calls(p_lead_id)`
- **Param:** `p_lead_id` (uuid)
- **Returns:** All `calls_data` rows for this lead

---

### 4.3 Outreach Logs Queries

#### `mql_get_logs_paginated(p_page, p_limit, p_lead_id?, p_action_type?, p_status?, p_date_from?, p_date_to?)`
- **Params:**
  - `p_page` (integer) — 1-based
  - `p_limit` (integer) — rows per page
  - `p_lead_id` (uuid, optional) — filter for one lead
  - `p_action_type` (text, optional) — `'call'`, `'sms'`, `'email'`
  - `p_status` (text, optional) — `'sent'`, `'failed'`, `'skipped'`, `'no_answer'`
  - `p_date_from` (text, optional) — ISO date
  - `p_date_to` (text, optional) — ISO date
- **Returns:** Array of `mql_outreach_logs` rows + `total_count`

#### `mql_log_outreach_attempt(params)` — WRITE ONLY
Used by server to write log entries. Do not use from dashboard — read-only via `mql_get_logs_paginated`.

---

### 4.4 Conversations

#### `mql_get_conversations_list(p_page?, p_limit?, p_lead_id?, p_channel?, p_status?, p_lead_type?)`
- **Params:**
  - `p_channel` (text, optional) — `'sms'` or `'email'`
  - `p_status` (text, optional) — conversation status
  - `p_lead_type` (text, optional)
- **Returns:** Array with `total_count`

#### `mql_get_conversation(p_lead_id, p_channel)`
- **Params:** `p_lead_id` (uuid), `p_channel` (text)
- **Returns:** Single `ConversationRecord` or null:
```json
{
  "id": "uuid",
  "lead_id": "uuid",
  "channel": "sms",
  "messages": [
    { "role": "assistant", "content": "{MESSAGE_TEXT}", "timestamp": "ISO" },
    { "role": "user", "content": "{REPLY_TEXT}", "timestamp": "ISO" }
  ],
  "updated_at": "ISO"
}
```

---

### 4.5 Sequences & Config

#### `mql_get_sms_sequences()` → Array of all 7 SMS templates
#### `mql_get_email_sequences()` → Array of all 7 email sequences
#### `mql_get_cadence_config(p_cadence_name?)` → Full cadence schedule object
#### `mql_get_email_campaign_by_lead_type(p_lead_type)` → `{ instantly_campaign_id, campaign_name }`
#### `mql_get_ai_prompt(p_type)` → Prompt template string (type: `'email_sequence'` or `'sms_sequence'`)

---

### 4.6 Cold SMS RPC Functions

#### `cold_sms_get_sequences()` → All cold SMS sequence templates
#### `cold_sms_get_eligible_leads()` → Leads eligible for next cold SMS step
#### `cold_sms_log_attempt(params)` → Write cold SMS log entry (server only)
#### `cold_sms_upsert_analytics(params)` → Write cold SMS analytics (server only)

---

### 4.7 Cold Email RPC Functions

#### `cold_email_upsert_analytics(params)` → Write cold email analytics (server only)
#### `cold_email_mark_replied(params)` → Mark lead as having replied to cold email (server only)
#### `cold_log_event(params)` → Generic cold outreach event logger (server only)

---

## 5. Dashboard Pages — What to Show & How to Query

---

### PAGE 1: Overall Metrics (Home Dashboard)

**Goal:** Show a top-level snapshot of all outreach across all campaigns and channels.

#### KPI Cards — Top Row

| Metric | How to Get |
|---|---|
| Total Active MQL Leads | `mql_get_dashboard_stats()` → `active_leads` |
| Total Completed MQL Leads | `mql_get_dashboard_stats()` → `completed_leads` |
| Calls Sent Today | `mql_get_dashboard_stats()` → `calls_sent_today` |
| SMS Sent Today | `mql_get_dashboard_stats()` → `sms_sent_today` |
| Emails Sent Today | `mql_get_dashboard_stats()` → `emails_sent_today` |
| Total Touchpoints Today | `mql_get_dashboard_stats()` → `total_sent_today` |
| Errors Today | `mql_get_dashboard_stats()` → `errors_today` |
| Replies Received Today | `mql_get_dashboard_stats()` → `replies_received` |

#### Total Appointments Booked (All Time)
- **Calls:** `mql_get_call_analytics()` → `appointments_booked`
- **SMS:** `mql_get_sms_analytics()` → `appointments_booked`
- Display: Sum both together

#### 30-Day Daily Outreach Chart (Line/Bar)
- **Query:** `mql_get_outreach_analytics_by_type()` (no lead_type param = all)
- **X-axis:** `date`
- **Series:** `calls_sent`, `sms_sent`, `emails_sent`

#### Lead Status Breakdown (Donut/Pie)
Query directly:
```sql
SELECT status, COUNT(*) as count
FROM leads
WHERE "type of lead" IN ('mql', 'mqlHubspotList')
GROUP BY status
ORDER BY count DESC
```
Possible statuses: `'Interested'`, `'Rejected'`, `'Requested Callback for ...'`, `'Not Picked Up'`, `'Voicemail'`, `'Email Information'`, `'Not Right Person'`, `'Appointment Booked'`, `null` (not yet called)

---

### PAGE 2: Leads List

**Goal:** Browsable table of all leads with filters and search.

#### Query: `mql_get_leads_paginated(p_page, p_limit, p_status?, p_date_from?, p_date_to?, p_search?, p_lead_type?)`

#### Columns to Display in Table

| Column | Source | Notes |
|---|---|---|
| Name | `contact_name` | |
| Company | `company_name` | |
| Email | `email` | |
| Phone | `personal_phone_number` | |
| Status | `status` | e.g. "Interested", "Appointment Booked" |
| Lead Type | `"type of lead"` | 'mql' or 'mqlHubspotList' |
| New/Existing | `mqlLeadNewOrExisting` | 'new' or 'existing' |
| Current Step | `mql_current_step` | e.g. 'call_3' |
| Outreach Status | `outreach_status` | 'active' or 'completed' |
| Next Action | `next_outreach_at` | Formatted datetime |
| Appointment | `appointment_booked_for` | If booked |
| Created | `created_at` | |

#### Filters Available

| Filter | Column |
|---|---|
| Lead Type | `"type of lead"` |
| Outreach Status | `outreach_status` |
| Call Status | `status` |
| Date Range | `created_at` |
| Search | `contact_name`, `email`, `company_name` |
| New or Existing | `mqlLeadNewOrExisting` |

#### Pagination
- Show `total_count` from first row
- 50 rows per page default

---

### PAGE 3: Lead Detail View

**Goal:** Full profile of a single lead — all outreach history, call transcripts, SMS/email conversations, and status.

Click any lead in the leads list → navigate to `/leads/{id}`

#### Data Sources for Detail View

**Lead Profile Header:**
- `mql_get_lead_detail(lead_id)` → Full leads row
- Display: name, company, email, phone, status, location, website, leadtype, appointment info

**Outreach Timeline:**
- `mql_get_lead_logs(lead_id)` → All `mql_outreach_logs` rows
- Sort by `triggered_at` descending
- Show: action_type icon (call/SMS/email), sequence_step, status badge, timestamp
- On error: show `error_message`

**Call History:**
- `mql_get_lead_calls(lead_id)` → All `calls_data` rows
- For each call: show `call_status`, `total_duration_seconds`, `call_made_at`, `call_recording_url`, transcript toggle

**Call Transcript:**
- From `calls_data.call_transcript` — display as formatted conversation
- From `calls_data.call_summary` — show summary box

**SMS Conversation:**
- `mql_get_conversation(lead_id, 'sms')` → Messages array
- Render as chat bubbles: `role: 'assistant'` = outbound, `role: 'user'` = inbound

**Email Events:**
- From `conversations.email_events` JSONB array
- Show timeline: Sent → Opened → Link Clicked (with timestamps)

**HubSpot Info:**
- From leads: `hubspot_contact_vid`, `hubspot_contact_url`, `hubspotContactSummary`

**Booking Info:**
- `appointment_booked_for`, `appointment_booked_for_hubspot_tz`, `hubspot_meeting_link`

**Generated Sequence Preview:**
- `mql_get_generated_sequence(lead_id)` → Show AI-generated email/SMS bodies

---

### PAGE 4: MQL Outreach Logs

**Goal:** Full paginated log of every outreach attempt.

#### Query: `mql_get_logs_paginated(p_page, p_limit, p_lead_id?, p_action_type?, p_status?, p_date_from?, p_date_to?)`

#### Columns

| Column | Source |
|---|---|
| Triggered At | `triggered_at` |
| Lead Name | `lead_name` |
| Lead Email | `lead_email` |
| Action | `action_type` (with icon) |
| Step | `sequence_step` |
| Status | `status` (badge: green=sent, red=failed, gray=skipped) |
| Call ID | `ultravox_call_id` (if call) |
| SMS ID | `telnyx_message_id` (if SMS) |
| Error | `error_message` (if failed) |

#### Filters: `action_type`, `status`, `date_from`, `date_to`, lead search

---

### PAGE 5: Call Metrics

**Goal:** Detailed call performance metrics.

#### Summary Stats (from `call_analytics` table — aggregate row)
| Metric | Column |
|---|---|
| Total Calls Sent | `calls_sent` |
| Calls Picked Up | `calls_picked_up` |
| Pickup Rate | `calls_picked_up / calls_sent * 100` |
| Voicemails | `voicemails` |
| Not Picked Up | `notPickedUp` |
| Interested | `interested` |
| Rejected | `offer_rejected` |
| Requested Callback | `requested_callback` |
| Email Info Sent | `sent_info_email` |
| Appointments Booked | `appointments_booked` |
| Booking Failed | `appointment_booking_failed` |
| Wrong Number | `incorrect_contact_info` |
| Total Duration (min) | `"duration in minutes"` |
| Total Cost (cents) | `"cost in cents"` |

**Fetch via:** `mql_get_call_analytics()` OR direct query with date filter

#### Daily Trend Chart (last 30 days)
```sql
SELECT 
  created_at_date,
  calls_sent,
  calls_picked_up,
  voicemails,
  "notPickedUp",
  interested,
  appointments_booked
FROM call_analytics
WHERE created_at_date >= CURRENT_DATE - INTERVAL '30 days'
ORDER BY created_at_date ASC
```

#### Recent Calls Table
- **Query:** `GET /api/logs/calls?page=1&limit=25`
- **Columns:** `call_made_at`, `lead_id`, `call_status`, `total_duration_seconds`, `first_call_or_second`, `call_type_normal_or_followup`

#### Outcome Distribution (Pie Chart)
- Calculate from `call_analytics` totals: interested / rejected / voicemail / not_picked_up / appointments_booked

---

### PAGE 6: SMS Metrics

**Goal:** SMS performance overview.

#### Summary Stats (from `sms_analytics` table)
| Metric | Column |
|---|---|
| Total Messages Sent | `messages_sent` |
| Messages Replied To | `messages_replied_to` |
| Reply Rate | `messages_replied_to / messages_sent * 100` |
| Interested | `interested` |
| Appointments Booked | `appointments_booked` |
| Wrong Number | `incorrect_contact_info` |

**Fetch via:** `mql_get_sms_analytics()`

#### Daily SMS Trend
```sql
SELECT 
  created_at_date,
  messages_sent,
  messages_replied_to,
  appointments_booked
FROM sms_analytics
WHERE created_at_date >= CURRENT_DATE - INTERVAL '30 days'
ORDER BY created_at_date ASC
```

#### MQL SMS Log (from outreach logs)
- `mql_get_logs_paginated(p_action_type='sms')` to see per-step SMS sends

---

### PAGE 7: Email Metrics

**Goal:** Email performance from both MQL campaigns and Instantly tracking.

#### MQL Email Stats (from outreach logs)
- `mql_get_db_email_analytics()` → `{ total_emails, sent, failed, skipped }`

#### Instantly Campaign Stats
- **Query:** `GET /api/analytics/instantly` → fetches from Instantly API
- **Returns:** Per-campaign stats including opens, clicks, replies, bounces

#### Email Events from Conversations
- Query `conversations.email_events` JSONB for event-level tracking:
```sql
SELECT 
  lead,
  email_events
FROM conversations
WHERE email_events IS NOT NULL
  AND email_events != '[]'::jsonb
```
- Process JSONB to count: `email_sent`, `email_opened`, `email_link_clicked`

#### Cold Email Analytics (separate pipeline)
```sql
SELECT 
  date,
  emails_sent,
  replies,
  interested,
  appointments_booked
FROM cold_email_analytics
WHERE date >= CURRENT_DATE - INTERVAL '30 days'
ORDER BY date ASC
```

---

### PAGE 8: Cold SMS Metrics

**Goal:** Performance of the cold SMS outreach pipeline.

#### Lead Pipeline Stats
```sql
SELECT 
  cold_sms_status,
  COUNT(*) as count
FROM leads
WHERE cold_sms_status != 'pending'
GROUP BY cold_sms_status
```

#### Reply Stats
```sql
SELECT
  COUNT(*) FILTER (WHERE cold_sms_replied = true) as replied,
  COUNT(*) FILTER (WHERE cold_sms_status = 'completed') as completed,
  COUNT(*) FILTER (WHERE cold_sms_chatback_followup_active = true) as in_chatback,
  AVG(cold_sms_messages_sent) as avg_messages_per_lead
FROM leads
WHERE cold_sms_status != 'pending'
```

#### Sequence Template View
- `cold_sms_get_sequences()` → display editable template cards

---

## 6. Date Filtering — How It Works Per Table

| Table | Date Column | Filter Example |
|---|---|---|
| `leads` | `created_at_date` (date) | `WHERE created_at_date = 'YYYY-MM-DD'` |
| `leads` | `updated_at_date` (date) | `WHERE updated_at_date BETWEEN 'YYYY-MM-DD' AND 'YYYY-MM-DD'` |
| `calls_data` | `created_at_date` (date) | `WHERE created_at_date = 'YYYY-MM-DD'` |
| `call_analytics` | `created_at_date` (date) | `WHERE created_at_date >= 'YYYY-MM-DD'` |
| `sms_analytics` | `created_at_date` (date) | `WHERE created_at_date >= 'YYYY-MM-DD'` |
| `cold_email_analytics` | `date` (date) | `WHERE date >= 'YYYY-MM-DD'` |
| `mql_outreach_logs` | `triggered_at` (timestamptz) | `WHERE triggered_at >= 'YYYY-MM-DDT00:00:00Z'` |
| `conversations` | `created_at_date` (date) | `WHERE created_at_date = 'YYYY-MM-DD'` |

**IMPORTANT:** `mql_outreach_logs` does NOT have a `_date` column — always filter using `triggered_at::date = 'YYYY-MM-DD'` or `triggered_at >= start AND triggered_at < end`.

**Timezone:** All {BUSINESS_TIMEZONE}-sensitive operations happen server-side. The DB stores UTC. When displaying timestamps to the user, convert to {BUSINESS_TIMEZONE}.

**"Today" in queries:** Use `CURRENT_DATE` in SQL or compute the UTC range for today in {BUSINESS_TIMEZONE}:
- Apply the UTC offset of {BUSINESS_TIMEZONE}, including any daylight saving change
- "Today (local)" → `WHERE triggered_at >= (CURRENT_DATE AT TIME ZONE '{BUSINESS_TIMEZONE}') AND triggered_at < ((CURRENT_DATE + INTERVAL '1 day') AT TIME ZONE '{BUSINESS_TIMEZONE}')`

---

## 7. Per-Lead Detail View — All Data Sources

When a user clicks into a single lead, pull these in parallel:

```
1. mql_get_lead_detail(lead_id)        → Full lead profile
2. mql_get_lead_logs(lead_id)          → All outreach log entries
3. mql_get_lead_calls(lead_id)         → All calls_data rows
4. mql_get_lead_conversation(lead_id)  → Full conversation history
5. mql_get_generated_sequence(lead_id) → AI-generated email/SMS bodies
```

### Lead Status Badge Logic

Map `leads.status` to badge color:

| Status Value | Badge Color |
|---|---|
| `'Appointment Booked'` | Green |
| `'Interested'` | Blue |
| `'Requested Callback for ...'` | Purple |
| `'Email Information'` | Orange |
| `'Rejected'` | Red |
| `'Not Right Person'` | Red |
| `'Voicemail'` | Gray |
| `'Not Picked Up'` | Gray |
| `null` / `'Call Sent'` | Light gray |

### Call Duration Display

`total_duration_seconds` from `calls_data`:
- 0 seconds = "Not Answered"
- < 30 seconds = "Very Short Call"
- Display as: `${Math.floor(s/60)}m ${s%60}s`

### Outreach Step Icons

| `action_type` | Icon |
|---|---|
| `'call'` | Phone icon |
| `'sms'` | Message bubble |
| `'email'` | Envelope |

### Step Name Display
`sequence_step` values like `'call_1'`, `'text_3'`, `'email_2'`:
- Parse: `call_1` → "Call #1", `text_3` → "SMS #3", `email_2` → "Email #2"

---

## 8. Channel-Specific Metrics Pages

### Calls Channel Deep Dive

**Best call outcome breakdown — SQL:**
```sql
SELECT 
  call_status,
  COUNT(*) as count,
  ROUND(COUNT(*) * 100.0 / SUM(COUNT(*)) OVER (), 1) as pct
FROM calls_data
GROUP BY call_status
ORDER BY count DESC
```

**Average call duration by outcome:**
```sql
SELECT 
  call_status,
  ROUND(AVG(total_duration_seconds)) as avg_seconds
FROM calls_data
WHERE total_duration_seconds > 0
GROUP BY call_status
```

**Calls per day (trend):**
```sql
SELECT 
  created_at_date,
  COUNT(*) as calls,
  COUNT(*) FILTER (WHERE call_status NOT IN ('Not Picked Up', 'Voicemail')) as answered
FROM calls_data
GROUP BY created_at_date
ORDER BY created_at_date DESC
LIMIT 30
```

---

### SMS Channel Deep Dive

**SMS per step sent (from MQL logs):**
```sql
SELECT 
  sequence_step,
  COUNT(*) FILTER (WHERE status = 'sent') as sent,
  COUNT(*) FILTER (WHERE status = 'failed') as failed,
  COUNT(*) FILTER (WHERE status = 'skipped') as skipped
FROM mql_outreach_logs
WHERE action_type = 'sms'
GROUP BY sequence_step
ORDER BY sequence_step
```

**Reply rate by step:**
Join `mql_outreach_logs` + `leads` on `lead_id`:
```sql
SELECT 
  l.sequence_step,
  COUNT(*) as total_sent,
  SUM(CASE WHEN ld.sms_replied_to_or_not THEN 1 ELSE 0 END) as replied
FROM mql_outreach_logs l
JOIN leads ld ON l.lead_id = ld.id
WHERE l.action_type = 'sms' AND l.status = 'sent'
GROUP BY l.sequence_step
```

---

### Email Channel Deep Dive

**Email events from Instantly (via conversations):**
```sql
SELECT
  jsonb_array_elements(email_events)->>'type' as event_type,
  COUNT(*) as count
FROM conversations
WHERE email_events IS NOT NULL AND email_events != '[]'::jsonb
GROUP BY event_type
```

**Open rate:**
```
opens / sent * 100
```
where opens = count of `email_opened` events and sent = count of `email_sent` events from the JSONB.

---

## 9. Conversation & Transcript Display

### SMS Conversation (Chat UI)

**Source:** `mql_get_conversation(lead_id, 'sms')` → messages array
```json
{
  "messages": [
    { "role": "assistant", "content": "{MESSAGE_TEXT}", "timestamp": "..." },
    { "role": "user", "content": "{REPLY_TEXT}", "timestamp": "..." },
    { "role": "assistant", "content": "{MESSAGE_TEXT}", "timestamp": "..." }
  ]
}
```

**Render:** `role: 'assistant'` → right-aligned blue bubble, `role: 'user'` → left-aligned gray bubble

### Email Thread

**Source:** `conversations.email_events` JSONB + `conversations.email_content`

**Event timeline:**
```
📤 Email Sent (email_1) — {DATE} at {TIME}
👁️ Email Opened — {DATE} at {TIME}
🔗 Link Clicked — {DATE} at {TIME}
📤 Email Sent (email_2) — {DATE} at {TIME}
```

### Call Transcript

**Source:** `calls_data.call_transcript`

Format transcript as alternating speaker blocks:
- Parse turns: look for "Agent:" / "User:" prefixes OR line breaks
- Highlight key phrases: "appointment", "interested", "callback"

**Summary box:** `calls_data.call_summary`

**Recording:** `calls_data.call_recording_url` → embed audio player (if URL exists)

---

## 10. API Endpoints Reference

Base URL: `https://server.example.com`

### Analytics Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/analytics/dashboard?lead_type=mql` | Dashboard stats KPIs |
| GET | `/api/analytics/calls` | call_analytics aggregate |
| GET | `/api/analytics/sms` | sms_analytics aggregate |
| GET | `/api/analytics/email-db` | Email stats from mql_outreach_logs |
| GET | `/api/analytics/mql-outreach?lead_type=mql` | 30-day daily outreach breakdown |
| GET | `/api/analytics/instantly` | Instantly.ai campaign stats |

### Lead Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/leads?page=1&limit=50&search=q&status=active` | Paginated leads |
| GET | `/api/leads/:id` | Full lead detail |

### Log Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/logs?page=1&limit=50&action_type=call&status=sent` | Paginated outreach logs |
| GET | `/api/logs/calls?page=1&limit=25&search=q` | Call logs from calls_data |

### Conversation Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/conversations?page=1&limit=50` | All conversations |
| GET | `/api/conversations/:leadId` | Lead's conversation |
| GET | `/api/conversations/:leadId/calls` | Lead's call history |

### Sequence Config Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/sequences/sms` | All 7 SMS templates |
| PUT | `/api/sequences/sms/:key` | Update SMS template |
| GET | `/api/sequences/email` | All 7 email sequences |
| PUT | `/api/sequences/email/:key` | Update email sequence |
| GET | `/api/cadence` | Cadence schedule |
| PUT | `/api/cadence` | Update cadence |
| GET | `/api/campaign-config` | Campaign → Instantly mapping |
| PUT | `/api/campaign-config/:leadType` | Update mapping |

### Prompt Template Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/prompt-templates` | All AI prompt templates |
| PUT | `/api/prompt-templates/email_sequence` | Update email gen prompt |
| PUT | `/api/prompt-templates/sms_sequence` | Update SMS gen prompt |

### Cold SMS Endpoints

| Method | Endpoint | Returns |
|---|---|---|
| GET | `/api/cold-sms/sequences` | Cold SMS templates |
| PUT | `/api/cold-sms/sequences/:key` | Update cold SMS template |

### Scheduler Trigger Endpoints (Admin Only)

| Method | Endpoint | Action |
|---|---|---|
| POST | `/api/scheduler/run` | Trigger main MQL outreach scheduler |
| POST | `/api/scheduler/booking-followup` | Trigger booking followup |
| POST | `/api/scheduler/chatback-followup` | Trigger chatback followup |
| POST | `/api/scheduler/noshow-followup` | Trigger no-show followup |
| POST | `/api/scheduler/cold-sms-run` | Trigger cold SMS scheduler |

---

## APPENDIX A: Complete Lead Type → Campaign Channel Matrix

| Lead Type Column Value | MQL 21-Step Cadence | Cold SMS | Cold Email | Followup Calls |
|---|---|---|---|---|
| `'mql'` | YES | NO | NO | YES (post-booking) |
| `'mqlHubspotList'` | YES | NO | NO | YES (post-booking) |
| `'cold'` | NO | MAYBE (via cold_sms_status) | MAYBE (via Instantly) | NO |
| `null` | NO | MAYBE | MAYBE | NO |

---

## APPENDIX B: Key Status Transitions

### MQL Lead Lifecycle

```
Lead Created (n8n)
  → outreach_status = 'active'
  → outreach_plan populated
  → next_outreach_at set
  
Scheduler Fires (every 1 min)
  → outreach_lock = true
  → Execute current step (call/sms/email)
  → Advance to next step
  → outreach_lock = false
  
Each Call → calls_data row created
  → leads.status updated to outcome
  → call_analytics row upserted
  
After Step 21 (or completion trigger)
  → outreach_status = 'completed'
  → mql_completed_at = NOW()

Appointment Booked
  → leads.appointment_booked_for set
  → leads.hubspot_meeting_link set
  → booking_link_sent = true (if via booking link)
  → followup plan may activate
```

### Cold SMS Lead Lifecycle

```
Lead Created
  → cold_sms_status = 'pending'
  
Eligible for cold SMS (external trigger sets cold_sms_next_at)
  → cold_sms_status = 'active'
  → cold_sms_lock = true during send
  → cold_sms_messages_sent incremented
  → cold_sms_last_sent_at updated
  
Lead Replies
  → cold_sms_replied = true
  → cold_sms_last_reply_text updated
  → cold_sms_chatback_followup_active = true
  
Sequence Complete
  → cold_sms_status = 'completed'
  → cold_sms_completed_at = NOW()
  
Opt Out
  → cold_sms_status = 'opted_out'
```

---

## APPENDIX C: Important Notes for Dashboard AI

1. **Column name with spaces:** `leads."type of lead"` and `call_analytics."cost in cents"` and `call_analytics."duration in minutes"` all have spaces — always double-quote them in SQL.

2. **All RPC returns are text strings for numeric fields** — always parse with `parseInt()` or `parseFloat()` in JavaScript.

3. **`calls_data.lead_id` is text, not uuid** — when joining to `leads.id` (uuid), cast: `leads.id::text = calls_data.lead_id`

4. **`conversations.lead` is the lead's email string** — to join to leads: `conversations.lead = leads.email`

5. **There is no separate "cold leads" table** — all cold leads are in the main `leads` table, differentiated by `cold_sms_status` and `cold_email_*` columns.

6. **MQL outreach logs only cover the TypeScript server actions** — n8n-executed actions (pre-migration) are NOT in `mql_outreach_logs`. For historical call data, always check `calls_data` table.

7. **Instantly email events are tracked in `conversations.email_events`** — not in `mql_outreach_logs`. The scheduler logs email_1 send attempts in `mql_outreach_logs`, but email open/click/reply events come via Instantly webhook into `conversations`.

8. **Date columns ending in `_date`** (type: date) are pre-computed date-only versions of their corresponding timestamptz column. Use these for fast date-based filtering without timezone complications.

9. **`mql_get_dashboard_stats()` counts are for the MQL outreach server only** — they reflect activity in `mql_outreach_logs`, not the n8n cold call flows or Instantly email campaigns.

10. **The `call_analytics` and `sms_analytics` tables are legacy aggregate tables** — they are updated by n8n and include ALL calls/SMS across all campaigns (not just MQL). For MQL-specific channel breakdown, use `mql_outreach_logs` filtered by `action_type`.

---

*Document generated: YYYY-MM-DD | Based on live Supabase schema from project `{SUPABASE_PROJECT_REF}`*
