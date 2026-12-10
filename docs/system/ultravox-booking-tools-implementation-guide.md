# Ultravox In-Call Booking Tools — Full Implementation Guide

This document covers every detail needed to implement the 4 Ultravox in-call tools that allow an AI caller to check availability, book, cancel, and reschedule appointments in real time during a live phone call. Build this system for any project by following the spec below.

---

## What These Tools Do

During an Ultravox AI phone call, the agent can invoke 4 HTTP tool endpoints at any moment in the conversation:

| Tool Name | HTTP Endpoint | What It Does |
|-----------|---------------|--------------|
| `check_availability` | `POST /webhooks/tools/availability` | Fetches available slots from Cal.com for the next 14 days, runs them through an AI model, and returns a natural spoken response the agent reads aloud |
| `book_appointment` | `POST /webhooks/tools/book-appointment` | Books the agreed time on Cal.com and updates the lead record in DB |
| `cancel_appointment` | `POST /webhooks/tools/cancel-appointment` | Cancels the existing Cal.com booking and clears all appointment fields from DB |
| `reschedule_appointment` | `POST /webhooks/tools/reschedule-appointment` | Cancels old Cal.com booking → books new slot → updates DB, all in one atomic flow |

---

## Required External Services

| Service | Purpose |
|---------|---------|
| **Cal.com** | Appointment booking platform — slot fetching + booking via REST API v2 |
| **Supabase** (or any Postgres) | Leads database — reading lead records, writing appointment state |
| **AI Model endpoint** | Generates the natural spoken availability response (any Claude/GPT endpoint works) |
| **Ultravox** | AI voice calling platform — calls these endpoints as in-call tools |

---

## Environment Variables Required

```env
# Cal.com
CAL_COM_API_KEY=                    # Bearer token from Cal.com API settings

# Ultravox
ULTRAVOX_API_KEY=                   # For fetching conversation history server-side

# AI reply endpoint (used for availability spoken response)
AI_SERVER_URL=                      # Your Claude/GPT API wrapper endpoint
AI_SERVER_TOKEN=                    # Auth token for AI endpoint

# Database
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
```

---

## Cal.com Setup Requirements

1. **Create an Event Type** for each calendar/rep (or one event type if single rep).
2. Note the `eventTypeId` (numeric, found in the Cal.com event type URL).
3. Generate a **Personal Access Token** or **OAuth token** from Cal.com API settings.
4. The API used is **Cal.com v2** — base URL `https://api.cal.com/v2`.
5. Two API versions are used:
   - Slots: `cal-api-version: 2024-09-04`
   - Bookings: `cal-api-version: 2026-02-25`

For a **single-rep system** (one event type), hardcode the `eventTypeId` directly in the server code.

---

## Database Tables & Columns Required

### `leads` table (existing)

The availability/booking tools read and write these columns on the `leads` table:

| Column | Type | Description |
|--------|------|-------------|
| `id` | uuid | Primary key |
| `email` | text | Contact email |
| `phone` | text | Contact phone |
| `contact_name` | text | Full name (written on booking) |
| `company_name` | text | Company name (sent to Cal.com) |
| `appointment_booked_for` | text | Human-readable confirmed time string |
| `appointment_booked_for_local_tz` | text | Local ISO `YYYY-MM-DDTHH:MM:SS` (no offset) — used by downstream systems |
| `meeting_link` | text | Video/meeting URL returned by Cal.com |
| `cal_com_booking_uid` | text | Cal.com booking UID (used for cancel/reschedule) |
| `appointment_booked_email_to_send_invites_to` | text | Email used at booking time |
| `appointment_noshow_followup_sequence_active` | boolean | Set to `false` on booking/cancel |
| `outreach_status` | text | Set to `'paused_appointment_booked'` on book/reschedule; `'active'` on cancel |
| `ultravox_call_id` | text | Ultravox call ID (fallback for lead lookup) |

### `outreach_logs` table

Used to look up which lead a call belongs to:

| Column | Type | Description |
|--------|------|-------------|
| `lead_id` | uuid | FK to `leads.id` |
| `ultravox_call_id` | text | Ultravox call ID logged at dispatch time |
| `triggered_at` | timestamptz | Used for ordering (latest first) |

---

## Lead Lookup Logic (Critical)

Every tool handler resolves a lead record from the `call_id` Ultravox provides automatically. The fallback chain is:

```
1. Query outreach_logs WHERE ultravox_call_id = call_id
   → If found, use lead_id to fetch from leads table

2. If not found: query leads WHERE ultravox_call_id = call_id directly

3. If still not found: parse callMetadata JSON sent by Ultravox
   → Extract callMetadata.email → query leads WHERE email = that email

4. Test fallback only: hardcode a test email for dev/testing
```

**This lookup must be implemented before every operation.** The `call_id` is automatically included by Ultravox with every tool call — you do not need to ask the AI to pass it.

---

## Server Route Registration

Mount these routes on your Express server:

```typescript
// Mount at /webhooks prefix
app.use('/webhooks', webhookRouter);

// Inside webhookRouter:
router.post('/tools/availability',            handleCheckAvailability);
router.post('/tools/book-appointment',        handleBookAppointment);
router.post('/tools/cancel-appointment',      handleCancelAppointment);
router.post('/tools/reschedule-appointment',  handleRescheduleAppointment);
```

Full endpoint URLs (replace base domain):

```
POST https://yourserver.com/webhooks/tools/availability
POST https://yourserver.com/webhooks/tools/book-appointment
POST https://yourserver.com/webhooks/tools/cancel-appointment
POST https://yourserver.com/webhooks/tools/reschedule-appointment
```

---

## Tool 1 — `check_availability`

**Endpoint:** `POST /webhooks/tools/availability`

### What Ultravox Sends (Request Body)

| Parameter | Source | Description |
|-----------|--------|-------------|
| `call_id` | Automatic | Ultravox call ID — used to look up the lead |
| `callMetadata` | Automatic | JSON blob set at call dispatch time — used as lead lookup fallback via `callMetadata.email` |
| `prospect_request` | Dynamic (AI fills this) | The exact thing the prospect just said about scheduling, e.g. "Do you have anything Thursday afternoon?" |
| `timezone` | Dynamic (AI fills this) | IANA timezone of the prospect if detected, e.g. `"{SECOND_TIMEZONE}"`. Default: `"{BUSINESS_TIMEZONE}"` |

### Server-Side Processing

1. **Fetch conversation history** server-side from Ultravox API (`/api/calls/{call_id}/messages?pageSize=100`) so the AI knows what slots were already discussed and can avoid repeating rejected options.
2. **Look up the lead** using the call_id fallback chain described above.
3. **Fetch available slots** from Cal.com v2 slots API for the next 14 days, filtered to business hours (10 AM – 6 PM in your timezone).
4. **Filter** to only slots at least 1 hour in the future.
5. **Convert** slots to the prospect's display timezone if they're in a different zone.
6. **Run an AI prompt** that takes the slot list + conversation history + prospect's question and generates a natural, conversational 2–4 sentence spoken response.
7. Return `{ response: "..." }` — the agent reads this aloud verbatim.

### Response Format

```json
{ "response": "Sure! I have Tuesday the 20th at 2 PM and Thursday the 22nd at 10 AM {TIMEZONE_LABEL} available. Would either of those work for you?" }
```

### Cal.com Slots API Call

```
GET https://api.cal.com/v2/slots
Headers:
  cal-api-version: 2024-09-04
  Authorization: Bearer {CAL_COM_API_KEY}
Params:
  eventTypeId: {your_event_type_id}
  start: YYYY-MM-DD  (today)
  end:   YYYY-MM-DD  (today + 14 days)
  timeZone: {BUSINESS_TIMEZONE}
```

### AI Prompt Rules (for the spoken response)

- 2–4 sentences maximum
- All times in the prospect's timezone
- If prospect asked about a specific time: confirm if available, or offer 2–3 nearest alternatives
- If general question: list next 3 available slots
- Never list more than 3 options
- Never repeat slots already offered and rejected in the conversation history
- No JSON, bullets, or markdown — plain spoken sentences only

---

## Tool 2 — `book_appointment`

**Endpoint:** `POST /webhooks/tools/book-appointment`

### What Ultravox Sends (Request Body)

| Parameter | Source | Type | Description |
|-----------|--------|------|-------------|
| `call_id` | Automatic | string | Ultravox call ID |
| `callMetadata` | Automatic | JSON string | Dispatch-time metadata — used for fallback lead lookup via `callMetadata.email` |
| `selected_time` | Dynamic (AI fills) | string | Local clock time in `YYYY-MM-DDTHH:MM:SS` format with **no timezone offset**. This is the time the prospect confirmed. Example: `"2030-01-20T14:00:00"` |
| `timezone` | Dynamic (AI fills) | string | IANA timezone the prospect is in. Default: `"{BUSINESS_TIMEZONE}"`. Accepted values: `{BUSINESS_TIMEZONE}`, `{SECOND_TIMEZONE}`, `{TIMEZONE_3}`, `{TIMEZONE_4}`, `{TIMEZONE_5}`, `{TIMEZONE_6}` |
| `first_name` | Dynamic (AI fills) | string | Confirmed first name |
| `last_name` | Dynamic (AI fills) | string | Confirmed last name — use `"."` if unknown |
| `email` | Dynamic (AI fills) | string | Confirmed email address |

### Validation Rules (enforced server-side)

- `call_id`, `selected_time`, `first_name`, `email` are all required
- Email must match `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`
- `selected_time` must match `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/` — no UTC offset
- Selected time must be at least 30 minutes in the future

### Server-Side Processing

1. **Validate all inputs** (see rules above).
2. **Convert `selected_time` + `timezone` → UTC milliseconds** using the Intl offset trick (no external libraries needed — see implementation notes below).
3. **Look up the lead** using call_id fallback chain.
4. **Book on Cal.com** via `POST https://api.cal.com/v2/bookings` with:
   - Attendee name, email, timezone, phone
   - `eventTypeId` (your event type)
   - Slot conflict auto-retry: if the first attempt fails with a slot conflict, automatically find the nearest available slot within ±3 days and retry
5. **Update DB** (leads table) with all appointment fields.
6. **Stop all outreach sequences** for this lead (so no more calls/SMS go out while appointment is pending).
7. Return confirmation response.

### DB Fields Written on Book

```sql
UPDATE leads SET
  appointment_booked_for                       = 'January 20th 2030 at 2:00 PM',
  appointment_booked_for_local_tz              = '2030-01-20T14:00:00',
  meeting_link                                 = 'https://...',
  cal_com_booking_uid                          = 'cal-com-uid-xxx',
  appointment_booked_email_to_send_invites_to  = 'person@example.com',
  contact_name                                 = 'First Last',
  appointment_noshow_followup_sequence_active  = false,
  outreach_status                              = 'paused_appointment_booked'
WHERE id = {lead_id};
```

### Cal.com Booking API Call

```
POST https://api.cal.com/v2/bookings
Headers:
  cal-api-version: 2026-02-25
  Authorization: Bearer {CAL_COM_API_KEY}
  Content-Type: application/json
Body:
{
  "eventTypeId": {your_event_type_id},
  "start": "2030-01-20T19:00:00.000Z",  ← UTC ISO string
  "attendee": {
    "name": "First Last",
    "email": "person@example.com",
    "timeZone": "{BUSINESS_TIMEZONE}",
    "language": "en",
    "phoneNumber": "+1234567890"
  },
  "bookingFieldsResponses": {
    "attendeePhoneNumber": "+1234567890",
    "smsReminderNumber": "+1234567890"
  }
}
```

### Slot Conflict Auto-Retry Logic

If Cal.com responds with a slot conflict error (contains "already has booking", "not available", "no slots", "unavailable", or "host conflict"):

1. Query slots ±3 days around the requested time
2. Find the nearest future slot (at least 30 min from now)
3. Retry booking with that slot
4. Set `slotSubstituted: true` in the result — the response to the agent will note this

### Response Format

```json
{
  "success": true,
  "confirmation": "Your appointment is confirmed for January 20th 2030 at 2:00 PM. A confirmation email will be sent to person@example.com.",
  "appointment_time": "January 20th 2030 at 2:00 PM",
  "timezone_note": "",
  "meeting_link": "https://...",
  "uid": "cal-com-uid-xxx"
}
```

### Timezone Conversion (No External Libraries)

Convert `"YYYY-MM-DDTHH:MM:SS"` + IANA timezone → UTC milliseconds using the Intl offset trick:

```typescript
function localTimeToUtcMs(localDatetime: string, timezone: string): number {
  const [datePart, timePart] = localDatetime.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = (timePart ?? '00:00:00').split(':').map(Number);

  // Treat local time as UTC anchor
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second ?? 0);

  // Format that UTC in the target timezone to find local representation
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
    hour12: false,
  });

  const parts = fmt.formatToParts(new Date(utcGuess));
  const get = (type: string) => parseInt(parts.find(p => p.type === type)?.value ?? '0', 10);

  const localShown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  const offset = utcGuess - localShown;
  return utcGuess + offset;
}
```

---

## Tool 3 — `cancel_appointment`

**Endpoint:** `POST /webhooks/tools/cancel-appointment`

### What Ultravox Sends (Request Body)

| Parameter | Source | Description |
|-----------|--------|-------------|
| `call_id` | Automatic | Used to look up the lead |
| `callMetadata` | Automatic | Fallback lead lookup |

No dynamic parameters needed — the lead's existing booking is looked up from DB.

### Server-Side Processing

1. **Look up the lead** using call_id fallback chain.
2. **Check if appointment exists** (`lead.appointment_booked_for` must not be null). If no appointment, return a soft "nothing to cancel" response.
3. **Cancel Cal.com booking** via `POST https://api.cal.com/v2/bookings/{uid}/cancel` using the stored `cal_com_booking_uid`.
   - If no UID stored, fall back: query Cal.com `GET /v2/bookings?attendeeEmail={email}` and cancel the first `upcoming` or `accepted` booking found.
4. **Clear all appointment fields** from DB regardless of Cal.com success/failure.
5. Return success response.

### DB Fields Cleared on Cancel

```sql
UPDATE leads SET
  appointment_booked_for                       = NULL,
  appointment_booked_for_local_tz              = NULL,
  meeting_link                                 = NULL,
  cal_com_booking_uid                          = NULL,
  appointment_booked_email_to_send_invites_to  = NULL,
  appointment_noshow_followup_sequence_active  = false,
  outreach_status                              = 'active'
WHERE id = {lead_id};
```

### Cal.com Cancellation API Call

```
POST https://api.cal.com/v2/bookings/{uid}/cancel
Headers:
  cal-api-version: 2026-02-25
  Authorization: Bearer {CAL_COM_API_KEY}
  Content-Type: application/json
Body:
{
  "cancellationReason": "Rescheduling requested during call"
}
```

### Response Format

```json
{
  "success": true,
  "message": "The appointment (January 20th 2030 at 2:00 PM) has been cancelled. The lead is now available for rescheduling. Please use the availability tool to offer new times.",
  "cal_com_cancelled": true
}
```

---

## Tool 4 — `reschedule_appointment`

**Endpoint:** `POST /webhooks/tools/reschedule-appointment`

### What Ultravox Sends (Request Body)

Same parameters as `book_appointment`:

| Parameter | Source | Type | Description |
|-----------|--------|------|-------------|
| `call_id` | Automatic | string | Ultravox call ID |
| `callMetadata` | Automatic | JSON string | Fallback lead lookup |
| `selected_time` | Dynamic (AI fills) | string | New time as `YYYY-MM-DDTHH:MM:SS` — no timezone offset |
| `timezone` | Dynamic (AI fills) | string | Prospect's IANA timezone |
| `first_name` | Dynamic (AI fills) | string | Confirmed first name |
| `last_name` | Dynamic (AI fills) | string | Confirmed last name — use `"."` if unknown |
| `email` | Dynamic (AI fills) | string | Confirmed email |

### Server-Side Processing (order matters)

1. **Validate inputs** (same rules as book_appointment).
2. **Convert `selected_time` + `timezone` → UTC milliseconds**.
3. **Look up the lead** using call_id fallback chain.
4. **Cancel old Cal.com booking** (best-effort — don't abort if this fails).
5. **Book new slot** on Cal.com (with the same slot-conflict auto-retry as book_appointment).
6. **Update DB** with new appointment fields (same columns as book_appointment).
7. Return confirmation with both previous and new appointment times.

### Response Format

```json
{
  "success": true,
  "confirmation": "Your appointment has been rescheduled to January 22nd 2030 at 10:00 AM. A confirmation email will be sent to person@example.com.",
  "previous_appointment": "January 20th 2030 at 2:00 PM",
  "new_appointment_time": "January 22nd 2030 at 10:00 AM",
  "meeting_link": "https://...",
  "uid": "cal-com-uid-yyy"
}
```

---

## Ultravox Agent Tool Configuration

Add these 4 tool definitions to your Ultravox agent. Set `baseUrlPattern` to your server's full endpoint URL.

```json
[
  {
    "name": "check_availability",
    "description": "Check available appointment slots. Call this when the prospect asks about scheduling, mentions times, or expresses interest in booking a meeting. Returns a natural spoken response listing available times. After returning the response, read it aloud to the prospect naturally.",
    "http": {
      "baseUrlPattern": "https://yourserver.com/webhooks/tools/availability",
      "httpMethod": "POST"
    },
    "parameters": {
      "type": "object",
      "properties": {
        "prospect_request": {
          "type": "string",
          "description": "The exact words the prospect just said about scheduling or availability. Include their full statement so the availability tool can respond to their specific request. Example: 'Do you have anything Thursday afternoon?' or 'What about next week?'"
        },
        "timezone": {
          "type": "string",
          "description": "The IANA timezone of the prospect if you have detected it from the conversation. Examples: '{SECOND_TIMEZONE}', '{BUSINESS_TIMEZONE}', '{TIMEZONE_4}'. Leave empty if unknown — the system will default to the business timezone.",
          "default": "{BUSINESS_TIMEZONE}"
        }
      },
      "required": ["prospect_request"]
    },
    "automaticParameters": [
      {
        "name": "call_id",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_CALL_ID"
      },
      {
        "name": "callMetadata",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_METADATA"
      }
    ]
  },
  {
    "name": "book_appointment",
    "description": "Book an appointment for the prospect. Call this ONLY after: (1) you have confirmed their preferred time using check_availability, (2) you have verbally confirmed their first name, last name, and email address with them. Do NOT call this until you have verbally confirmed all three with the prospect. After booking, read the confirmation aloud.",
    "http": {
      "baseUrlPattern": "https://yourserver.com/webhooks/tools/book-appointment",
      "httpMethod": "POST"
    },
    "parameters": {
      "type": "object",
      "properties": {
        "selected_time": {
          "type": "string",
          "description": "The agreed appointment time as a local clock time string in the format 'YYYY-MM-DDTHH:MM:SS' with NO timezone offset. This is the time in the prospect's timezone. Example: '2030-01-20T14:00:00' means 2:00 PM in the prospect's local time. Never include a 'Z' or '+00:00' suffix."
        },
        "timezone": {
          "type": "string",
          "description": "The IANA timezone of the prospect. Must be one of: '{BUSINESS_TIMEZONE}' (local), '{SECOND_TIMEZONE}' (local), '{TIMEZONE_3}' (local), '{TIMEZONE_4}' (local), '{TIMEZONE_5}' (local), '{TIMEZONE_6}' (local). Default to '{BUSINESS_TIMEZONE}' if unknown.",
          "default": "{BUSINESS_TIMEZONE}"
        },
        "first_name": {
          "type": "string",
          "description": "The prospect's first name as confirmed verbally during this call."
        },
        "last_name": {
          "type": "string",
          "description": "The prospect's last name as confirmed verbally during this call. Use '.' if the prospect only gave a first name."
        },
        "email": {
          "type": "string",
          "description": "The prospect's email address as confirmed verbally during this call. Must be a valid email format. Spell it out to confirm if needed."
        }
      },
      "required": ["selected_time", "first_name", "email"]
    },
    "automaticParameters": [
      {
        "name": "call_id",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_CALL_ID"
      },
      {
        "name": "callMetadata",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_METADATA"
      }
    ]
  },
  {
    "name": "cancel_appointment",
    "description": "Cancel the prospect's existing appointment. Call this when the prospect explicitly asks to cancel (not reschedule) their current appointment. After cancelling, confirm it verbally and offer to rebook at another time if they are open to it.",
    "http": {
      "baseUrlPattern": "https://yourserver.com/webhooks/tools/cancel-appointment",
      "httpMethod": "POST"
    },
    "parameters": {
      "type": "object",
      "properties": {}
    },
    "automaticParameters": [
      {
        "name": "call_id",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_CALL_ID"
      },
      {
        "name": "callMetadata",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_METADATA"
      }
    ]
  },
  {
    "name": "reschedule_appointment",
    "description": "Reschedule the prospect's existing appointment to a new time. Call this when the prospect wants to move their existing appointment. IMPORTANT: First call check_availability to confirm a new time with the prospect, then call this tool with the new agreed time. Requires first name, last name, and email — use info from the original booking if not re-confirmed.",
    "http": {
      "baseUrlPattern": "https://yourserver.com/webhooks/tools/reschedule-appointment",
      "httpMethod": "POST"
    },
    "parameters": {
      "type": "object",
      "properties": {
        "selected_time": {
          "type": "string",
          "description": "The new appointment time as a local clock time string in the format 'YYYY-MM-DDTHH:MM:SS' with NO timezone offset. Example: '2030-01-22T10:00:00' means 10:00 AM in the prospect's local time."
        },
        "timezone": {
          "type": "string",
          "description": "The IANA timezone of the prospect. Default to '{BUSINESS_TIMEZONE}' if unknown.",
          "default": "{BUSINESS_TIMEZONE}"
        },
        "first_name": {
          "type": "string",
          "description": "The prospect's first name."
        },
        "last_name": {
          "type": "string",
          "description": "The prospect's last name. Use '.' if unknown."
        },
        "email": {
          "type": "string",
          "description": "The prospect's email address. Must be a valid email."
        }
      },
      "required": ["selected_time", "first_name", "email"]
    },
    "automaticParameters": [
      {
        "name": "call_id",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_CALL_ID"
      },
      {
        "name": "callMetadata",
        "location": "PARAMETER_LOCATION_BODY",
        "knownValue": "KNOWN_PARAM_METADATA"
      }
    ]
  }
]
```

---

## Ultravox Agent System Prompt Guidance

Add these instructions to your Ultravox agent's system prompt to teach it when and how to use the tools:

```
## Scheduling Tools

You have 4 scheduling tools available. Use them as follows:

### check_availability
- Use whenever the prospect asks about times, availability, scheduling, or booking
- Pass their exact words as prospect_request
- Read the response aloud naturally — do not say "the tool returned" or mention any technical details
- If the prospect is in a different timezone than the business timezone, pass their timezone so times are shown in their local time

### book_appointment
- Only call AFTER:
  1. You have shown the prospect available times via check_availability
  2. They have verbally agreed to a specific time
  3. You have confirmed their: first name, last name, and email address
- The selected_time must be in YYYY-MM-DDTHH:MM:SS format (no timezone suffix)
- If they are in another timezone and said "2 PM my time", pass selected_time as "2030-01-20T14:00:00" and timezone as "{SECOND_TIMEZONE}"
- After calling, read the confirmation message aloud and tell them to expect a confirmation email

### cancel_appointment
- Only call when the prospect explicitly says they want to CANCEL (not reschedule)
- After cancelling, offer to rebook

### reschedule_appointment
- Use when the prospect wants to move an existing appointment
- First call check_availability to find and confirm a new time
- Then call reschedule_appointment with the new agreed time
- Requires same info as book_appointment: selected_time, timezone, first_name, last_name, email
```

---

## callMetadata Setup (at Call Dispatch Time)

When creating the Ultravox call via API, pass `metadata` with the lead's email so the tool endpoints can fall back to email lookup if call_id lookup fails:

```json
{
  "systemPrompt": "...",
  "selectedTools": [...],
  "metadata": {
    "email": "person@example.com",
    "lead_id": "uuid...",
    "contact_name": "First Last"
  }
}
```

This `metadata` object is what Ultravox passes back as `callMetadata` in every tool call request body.

---

## Error Handling Per Tool

All 4 endpoints follow this pattern:

| Scenario | HTTP Status | Response |
|----------|-------------|----------|
| Lead not found | 200 | Graceful spoken apology — agent offers to have a human follow up |
| Missing required params | 400 | `{ "error": "..." }` — agent asks user to re-confirm |
| Invalid email format | 400 | `{ "error": "... does not look like a valid email" }` |
| Invalid `selected_time` format | 400 | `{ "error": "Must be YYYY-MM-DDTHH:MM:SS..." }` |
| Time in the past | 400 | `{ "error": "Selected time is in the past or too soon" }` |
| Cal.com API error | 500 | `{ "error": "Booking failed: ..." }` |
| No appointment to cancel | 200 | Soft success: `{ "success": true, "message": "No appointment found..." }` |

---

## Implementation Checklist

- [ ] Set up a Cal.com account with one event type; note the `eventTypeId`
- [ ] Generate Cal.com API key
- [ ] Create the 4 route handlers on the Express server
- [ ] Implement lead lookup logic (call_id → logs table → leads table → callMetadata.email)
- [ ] Implement `localTimeToUtcMs` timezone conversion (no external libs)
- [ ] Implement slot filtering (business hours, at least 1h from now)
- [ ] Wire up the AI model for generating the spoken availability response
- [ ] Add all required DB columns to the leads table (see column list above)
- [ ] Set up `outreach_logs` table with `ultravox_call_id` column
- [ ] Set environment variables (Cal.com, Ultravox, AI, Database)
- [ ] Add the 4 tool definitions to the Ultravox agent (with correct `baseUrlPattern`)
- [ ] Add scheduling instructions to the agent system prompt
- [ ] Pass `metadata.email` in every call dispatch so fallback lookup works
- [ ] Test with a real Ultravox call end-to-end: availability → book → reschedule → cancel
