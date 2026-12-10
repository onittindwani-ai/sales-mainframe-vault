# Post-Booking Flow — All Campaign Types & Channels

What happens to a lead after they book an appointment, broken down by campaign type and channel.

---

## Universal Behaviors (Apply to Every Campaign & Channel)

These happen for **every** lead that books, regardless of campaign:

### 1. Outreach Cadence Stops
The MQL/closed-lost/no-show/cold scheduler checks `leads.appointment_booked_for` at the start of every step. If set, it immediately calls `completeLeadOutreach()`:
- `leads.outreach_status` → `'completed'`
- No further outreach steps execute

### 2. HubSpot Meeting Booked via Routing Server
`bookViaRoutingServer()` is the primary booking function for all campaigns and channels.
- First attempt: sends all form fields including rep-specific fields (`{CRM_FORM_FIELD_1}`, `years_in_business`, `{CRM_FORM_FIELD_2}`)
- If routing server returns `"formFields contains invalid name"` → retries with base fields only ({REP_NAME}'s round-robin link doesn't accept {REP_NAME}'s fields)
- Base fields always sent: `phone`, `company`, `email`, `firstName`, `lastName`, `startTime` (UTC ms), `timezone`, `duration` (1h)
- Result: HubSpot calendar appointment created for either {REP_NAME} (personal link) or the team (round-robin)

### 3. HubSpot Meeting ID Fetched (Async, with Retries)
`getHubSpotMeetingId()` polls `/crm/v3/objects/contacts/{vid}/associations/meetings` with progressive delays:
- Retries: 5 attempts — delays of 2s, 5s, 8s, 12s, 15s (~42s total max wait)
- Picks the highest numeric ID (most recently created meeting)
- Updates `leads.hubspot_meeting_id` when found
- Reason: HubSpot takes 10–30s to index a new meeting association after booking

### 4. Attendance Management System Triggered
`triggerAttendanceManagement()` fires immediately after booking (before meeting ID is retrieved):
```
POST https://server.example.com/appointment-webhook
{
  lead_id, appointment_at (UTC ISO), appointment_at_local (business local),
  phone_number, first_name, last_name, timezone: "{BUSINESS_TIMEZONE}",
  hubspot_meeting_id (empty string on first fire),
  hubspot_contact_id
}
```

### 5. SMS Appointment Reminders (Scheduler — All Campaigns)
`processAppointmentSmsReminders()` runs on a cron tick and sends 2 reminders to **every** lead with a booked appointment, regardless of campaign type:

**24-hour reminder** (fires when `appointment_booked_for_hubspot_tz` is 23.5–24.5h away):
```
"Hey {firstName}. This is {repName} from {BUSINESS_NAME}. Just a friendly reminder — we have a meeting scheduled for {appointmentDisplay}.

Meeting link: {meetingLink}

Looking forward to it!"
```

e.g. `{appointmentDisplay}` = `"Thursday, January 3 at 3:00 PM ({TIMEZONE_LABEL})"` — always formatted from `appointment_booked_for_hubspot_tz` (UTC ISO) converted to business TZ.

**2-hour reminder** (fires when `appointment_booked_for_hubspot_tz` is 1h45m–2h15m away):
```
"Hey {firstName}. Quick reminder — we're set to meet at {appointmentDisplay}.

Here's your link just in case: {meetingLink}.

See you soon!"
```

**From-number selection** for reminders — based on `leads.lead_campaign_type` (enum column):
| lead_campaign_type | From number | Profile |
|-----------------|------------|---------|
| `"Outbound Closed Lost Campaign"` | `CLOSED_LOST_TELNYX_FROM_NUMBER` | `CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID` |
| `"Outbound Cold Call Campaign"` | `COLD_SMS_TELNYX_FROM_NUMBER` | `COLD_SMS_TELNYX_MESSAGING_PROFILE_ID` |
| `"Outbound No-Show Campaign"`, `"Outbound Dormant Leads's Campaign"`, or any unrecognised value | `TELNYX_FROM_NUMBER` | `TELNYX_MESSAGING_PROFILE_ID` |

**Rep name** (`{repName}`) in reminder messages: fetched from HubSpot via `fetchContactOwnerFirstName(hubspot_contact_vid, HUBSPOT_ACCESS_TOKEN)` — calls `/crm/v3/objects/contacts/{vid}` to get `hubspot_owner_id`, then calls `/crm/v3/owners/{ownerId}` to get the owner's first name. Falls back to `"the {BUSINESS_NAME} team"` if no owner is set or the API call fails.

Both reminders are idempotent: `appt_sms_24h_sent_at` and `appt_sms_2h_sent_at` are stamped so they never send twice.

---

## Campaign-Specific Flows

---

## 1. MQL Campaign — Via Ultravox Call

**Trigger:** Ultravox `call.ended` webhook → `handleUltravoxWebhook()` → AI classifies outcome as `BOOKED`

### Step-by-step after booking:

1. **AI extracts appointment datetime** from transcript → `extractAppointmentDatetime()` → returns `"DD/MM/YYYY HH:MM"` business TZ
2. **AI extracts contact info** from transcript → `extractContactInfo()` → may update name/email if lead confirmed different info on the call
3. **Booking via routing server** → `bookViaRoutingServer()` (see Universal Behaviors)
4. **Immediate DB update** (`leads` table):
   - `appointment_booked_for` = human-readable formatted time (e.g. "14th January 2030 at 3:00 PM")
   - `appointment_booked_for_hubspot_tz` = UTC ISO string
   - `hubspot_meeting_link` = Google Meet or other link from HubSpot
   - `hubspot_meeting_calendar_event_id` = calendar event ID
   - `hubspot_meeting_id` = `""` (empty initially, filled async)
   - `appointment_noshow_followup_sequence_active` = `false` (not yet active — gets set to `true` if lead no-shows)
   - `followup_call_human_pickup_detected` = `true`
   - `contact_name` updated if transcript had different name
   - `email` updated if transcript had different email
5. **HubSpot contact properties updated:**
   - `appointment_date_and_time` = formatted time
   - `custom_meeting_link` = meeting link
   - `work_email` = appointment email
   - `outbound_contact_status` = `"Appointment Booked - Calls"`
6. **Attendance management triggered** (see Universal Behaviors)
7. **Background: meeting ID fetched & patched** into `leads.hubspot_meeting_id` (see Universal Behaviors)
8. **`calls_data` row updated:**
   - `call_status` = `"Appointment Booked - Calls"`
   - `lead_final_status` = `"Appointment Booked"`
9. **`call_analytics` incremented:** `appointments_booked` column
10. **Outreach cadence stopped:** Next scheduler tick sees `appointment_booked_for` is set → `completeLeadOutreach()` → `outreach_status = 'completed'`
11. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 2. MQL Campaign — Via SMS (Chatback/AI Reply)

**Trigger:** Lead replies to MQL SMS → Telnyx webhook → AI conversation handler → lead agrees to book

When the AI conversation detects a booking agreement via SMS:
1. Appointment datetime extracted from conversation
2. `bookViaRoutingServer()` called
3. `leads` table updated:
   - `appointment_booked_for` + `appointment_booked_for_hubspot_tz` set
   - `appointment_noshow_followup_sequence_active` = `false`
   - `outreach_status` = `'completed'`
4. Attendance management triggered
5. HubSpot meeting ID fetched async and patched in
6. **Outreach cadence stops:** `outreach_status = 'completed'` prevents further SMS/call/email steps
7. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 3. MQL Campaign — Via Email (Instantly)

Email campaigns are managed entirely by Instantly after `email_1` enrollment. The booking page is a HubSpot calendar link — when the lead books, HubSpot records the meeting directly. Our server never receives a webhook for this booking type.

**How the DB gets populated (via `src/jobs/booking-followup.ts`):**

1. When `email_1` is sent, the outreach scheduler stamps `leads.booking_link_sent_at` with the send timestamp
2. `processBookingFollowups()` runs on a cron tick; it finds leads where `booking_link_sent_at` is set, `hubspot_poll_done = false`, and at least 25 minutes have elapsed since the link was sent
3. It calls `pollHubSpotForBooking(hubspot_contact_vid, booking_link_sent_at)` — queries HubSpot's meetings search API to find any meeting created on that contact after the link was sent
4. If a meeting is found, it calls `handleBookingViaLink(lead, pollResult)` which writes all booking fields to the `leads` table:
   - `appointment_booked_for` — human-readable formatted datetime
   - `appointment_booked_for_hubspot_tz` — UTC ISO string (from HubSpot `hs_meeting_start_time`)
   - `hubspot_meeting_id` — the HubSpot meeting object ID
   - `hubspot_meeting_link` — meeting location / Google Meet URL
   - `outreach_status` = `'completed'`
   - `appointment_noshow_followup_sequence_active` = `false`
5. `hubspot_poll_done = true` is stamped to prevent re-polling

If the lead never booked within the poll window, `hubspot_poll_done = true` is still set after the window expires and outreach continues its normal cadence.

- **Outreach cadence stops** once `outreach_status = 'completed'` is set
- **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors) — these fire as soon as `appointment_booked_for_hubspot_tz` is populated, regardless of how the booking reached the DB

---

## 4. No-Show Campaign — Via Ultravox Call

**Trigger:** No-show follow-up call ends → `handleNoshowCallAnalysis()` → outcome = `BOOKED`

### Step-by-step after booking:

1. **`no_show_followups` row updated:**
   - `continue_followup_or_not` = `false` (stops future no-show calls)
   - `status` = `'booked'`
   - `last_followup_at` = now
   - `last_followup_step` = step number
2. **`leads` table updated:**
   - `followup_call_human_pickup_detected` = `true` (gates future no-show SMS too)
   - `call_summary` = AI-generated summary
3. **AI extracts appointment datetime** from transcript
4. **Booking via routing server** → `bookViaRoutingServer()` (see Universal Behaviors)
5. **HubSpot meeting ID fetched** → `leads.hubspot_meeting_id` patched
6. **Attendance management triggered** with confirmed meeting ID
7. **HubSpot contact properties updated:**
   - `outbound_contact_status` = `"No-show Call Step {N} — BOOKED"`
   - `outbound_campaign` = `"Outbound No-Show Campaign"`
   - Full call activity logged (transcript, summary, duration, outcome)
8. **`call_analytics`** row updated: `appointment_booked = true`
9. **No-show SMS sequence** stops: `followup_call_human_pickup_detected = true` is checked by the noshow-followup scheduler before sending each SMS — no further SMS attempts are made
10. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 5. No-Show Campaign — Via SMS Reply

**Trigger:** Lead replies to no-show SMS → Telnyx webhook → AI conversation → lead agrees to book

When booking confirmed via no-show SMS conversation:
1. `bookViaRoutingServer()` called
2. `leads` table updated:
   - `appointment_booked_for` + `appointment_booked_for_hubspot_tz` set
   - `sms_replied_to_or_not` = `true` (set when any reply detected; prevents Instantly email enrollment)
3. `no_show_followups` row: `sms_replied_to_or_not` = `true`
4. Attendance management triggered
5. HubSpot meeting ID fetched async
6. **No further no-show SMS sent** (`sms_replied_to_or_not = true` gates the sequence)
7. **Instantly enrollment is skipped** — the 5th SMS step only enrolls in Instantly if `sms_replied_to_or_not = false`
8. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 6. Closed-Lost Campaign — Via Ultravox Call

**Trigger:** Closed-lost follow-up call ends → call analysis webhook → outcome = `BOOKED` / human engaged

When a human picks up and engages (any positive outcome including BOOKED):
1. **`closed_lost_outreach_logs` row inserted** with `status = 'human_{outcome}'`
2. On next scheduler tick: `cl_get_eligible_leads` RPC checks for `human_%` log entries → if found, calls `completeLead()` → cadence stops
3. When specifically BOOKED:
   - AI extracts appointment datetime
   - `bookViaRoutingServer()` called
   - `leads` table updated: `appointment_booked_for`, `appointment_booked_for_hubspot_tz`, `hubspot_meeting_link`, `appointment_noshow_followup_sequence_active` = `false`
   - HubSpot contact properties updated
   - Attendance management triggered
   - HubSpot meeting ID fetched async
4. **All closed-lost outreach stops** immediately (cadence gate on `human_%` log)
5. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 7. Cold SMS Campaign — Via SMS Reply (Chatback)

**Trigger:** Lead replies to cold SMS → chatback conversation handler → lead agrees to book

Cold SMS uses AI chatback conversations (handled by `src/services/cold-sms-conversations.ts`). When booking confirmed:
1. `bookViaRoutingServer()` called
2. `leads` table updated:
   - `appointment_booked_for` + `appointment_booked_for_hubspot_tz` set
   - `appointment_noshow_followup_sequence_active` = `true` ← **note: this is set to true for cold leads, unlike MQL which sets it false**
   - `outreach_status` = `'completed'`
3. Attendance management triggered
4. HubSpot meeting ID fetched async
5. HubSpot contact properties updated
6. **Cold SMS sequence stops** (`cold_sms_replied = true` already set from first reply; subsequent cold SMS steps skip leads that have replied)
7. **Instantly email enrollment is skipped** — cold SMS only enrolls in Instantly if the lead never replied after all 3 SMS + chatback followups
8. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## 8. Cold SMS Campaign — Via Ultravox Call (Cold Calling)

**Trigger:** Cold outbound Ultravox call ends → `handleColdCallAnalysis()` → outcome = `BOOKED`

1. AI extracts appointment datetime and contact info from transcript
2. `bookViaRoutingServer()` called (primary booking method)
3. `leads` table updated:
   - `appointment_booked_for` + `appointment_booked_for_hubspot_tz` set
   - `appointment_noshow_followup_sequence_active` = `true`
   - `outreach_status` = `'completed'`
4. `triggerAttendanceManagement()` called
5. HubSpot meeting ID fetched async, patched into `leads.hubspot_meeting_id`
6. HubSpot contact properties and call activity updated
7. Cold SMS sequence stops (outreach_status = completed gates the cold SMS scheduler)
8. **SMS reminders sent** at T-24h and T-2h (see Universal Behaviors)

---

## Summary Table

| Campaign | Channel | Outreach Stops? | noshow_followup_active | Attendance Mgmt | HubSpot Updated | SMS Reminders |
|----------|---------|-----------------|----------------------|-----------------|-----------------|---------------|
| MQL | Ultravox Call | ✅ Yes (outreach_status=completed) | Set to `false` | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| MQL | SMS Chatback | ✅ Yes (outreach_status=completed) | Set to `false` | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| MQL | Email (Instantly) | ✅ Yes (scheduler gate) | n/a | n/a (external) | ✅ Via HubSpot directly | ✅ Yes (24h + 2h) |
| No-Show | Ultravox Call | ✅ Yes (continue_followup=false + followup_call_human_pickup_detected=true) | Stays false | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| No-Show | SMS Chatback | ✅ Yes (sms_replied=true) | Stays false | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| No-Show | Email (Instantly) | n/a (handled by Instantly) | n/a | n/a | ✅ Via HubSpot directly | ✅ Yes (24h + 2h) |
| Closed-Lost | Ultravox Call | ✅ Yes (completeLead on human_% log) | Set to `false` | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| Cold SMS | SMS Chatback | ✅ Yes (outreach_status=completed) | Set to `true` | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |
| Cold SMS | Ultravox Call | ✅ Yes (outreach_status=completed) | Set to `true` | ✅ Yes | ✅ Yes | ✅ Yes (24h + 2h) |

---

## Key DB Fields Changed on Any Booking

| Field | Value Set | Table |
|-------|-----------|-------|
| `appointment_booked_for` | Human-readable formatted time (e.g. "14th January 2030 at 3:00 PM") | `leads` |
| `appointment_booked_for_hubspot_tz` | UTC ISO string | `leads` |
| `hubspot_meeting_link` | Google Meet or calendar URL | `leads` |
| `hubspot_meeting_id` | HubSpot meeting object ID (fetched async) | `leads` |
| `hubspot_meeting_calendar_event_id` | Calendar event ID from HubSpot | `leads` |
| `appointment_noshow_followup_sequence_active` | `false` (MQL/Noshow/CL) or `true` (Cold) | `leads` |
| `outreach_status` | `'completed'` | `leads` |
| `appt_sms_24h_sent_at` | Timestamp when 24h reminder sent | `leads` |
| `appt_sms_2h_sent_at` | Timestamp when 2h reminder sent | `leads` |

---

## Appointment Booking Error Path

If `bookViaRoutingServer()` fails (booking rejected by HubSpot):
- `leads.status` = `'Appointment Booking Failed - Calls'`
- `leads.attempted_to_book_appointment_for` = the attempted time
- `leads.hubspot_appointment_booking_failed_error_details` = JSON error details
- HubSpot: `outbound_contact_status` = `"Appointment Booking Failed"`
- Error notification sent via `notifyAppointmentBookingFailed()` → POSTs to `ERROR_WEBHOOK_URL` (agency ops webhook) — notification goes to {REP_NAME}; same webhook as all other `notifyError()` calls in the system
- `call_analytics.appointment_booking_failed` incremented
- No reminders are sent (no `appointment_booked_for_hubspot_tz` set)
