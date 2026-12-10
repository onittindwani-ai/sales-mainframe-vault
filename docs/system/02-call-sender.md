# Workflow 02 — AI Call Sender (Ultravox via Telnyx)

## What It Does
Places an outbound AI phone call to a lead using Ultravox AI. The call is dialled physically via Telnyx. Ultravox runs the AI agent (voice: {VOICE_NAME}) during the call and later fires a webhook with the transcript and summary.

## Where the Code Lives
`src/services/calls.ts`

## Trigger
Called by the Outreach Scheduler (`dispatchCall`) when the current step action matches `call_*` (call_1 through call_7).

## Step-by-Step Execution

### Step 1 — Validate Env Vars
Checks that `ULTRAVOX_API_KEY`, `ULTRAVOX_AGENT_ID`, `ULTRAVOX_FROM_NUMBER` are present. Throws immediately if any are missing.

### Step 2 — Parallel Pre-fetch (runs concurrently)
Two async operations run at the same time via `Promise.all`:
1. **Fetch availability data** — calls `fetchAvailability(lead.email)` to get open calendar slots (from n8n.example.com). Result goes into `templateContext.availability_data`.
2. **Fetch conversations row ID** — queries `conversations` table for the most recent row matching `lead` = leadId. Returns the UUID or empty string. Goes into `templateContext.conversations_row_id` and `metadata.conversations_row_id`.

### Step 3 — Build Context Data
Computes all dynamic values in {BUSINESS_TIMEZONE} timezone:
- `todays_day` — e.g. "Saturday"
- `current_time` — e.g. "10:30 AM"
- `current_date` — e.g. "January 11th, 2030"
- `time_greeting` — "Good Morning!" / "Good Afternoon!" / "Good Evening!"
- `two_working_days` — next two Mon–Fri days e.g. "Monday or Tuesday"
- `call_type` — `"initial"` if step is `call_1`, else `"followup"`
- `first_call_or_second` — `"2"` if `lead.first_call_or_second === 2`, else `"1"`

### Step 4 — Build Ultravox Payload
Constructs two separate objects:

**`templateContext`** (full context — includes name, phone, availability):
- email, call_type, company_name, full_name, first_name, last_name
- todays_day, time_greeting, current_time, current_date, two_working_days
- first_call_or_second, website, lead_row_id, conversations_row_id
- voice_used = "{VOICE_NAME}", industry_segment = "{INDUSTRY}"
- personal_phone_number, availability_data

**`metadata`** (stored in Ultravox call record — no name/phone/availability):
- email, company_name, website, lead_row_id, conversations_row_id
- voice_used, industry_segment
- double_dial = "true" if second call, else "false"
- first_call_or_second, two_working_days, time_greeting, current_time, current_date, todays_day, call_type

**Voice config:**
- voice ID: `00000000-0000-0000-0000-000000000187` (ElevenLabs {VOICE_NAME})
- speed: 0.8, stability: 0.55, similarityBoost: 0.65, style: 0.2, useSpeakerBoost: true

**Medium (how call is physically dialled):**
- Telnyx outgoing: `to` = lead.phone, `from` = `+15550100000`

### Step 5 — POST to Ultravox API
`POST https://api.ultravox.ai/api/agents/{ULTRAVOX_AGENT_ID}/calls`
- Header: `X-API-Key: ULTRAVOX_API_KEY`
- Timeout: 15 seconds

**If the call fails with a retryable error** (rate limit, 429, 503, timeout keywords):
- Waits 30 seconds
- Retries once
- If retry also fails → throws error

**If non-retryable error** → throws immediately

### Step 6 — Return Call ID
Extracts `callId` (or `id`) from Ultravox response.
Returns: `{ callId, ultravoxCallId, status }`

## What Gets Written to Database
Nothing directly — the scheduler writes `mql_outreach_logs` after `sendCall` returns successfully.

The Ultravox webhook (Workflow 05) handles all post-call DB writes (calls_data, conversations, outreach_logs update).

## Key Env Vars
| Var | Purpose |
|-----|---------|
| `ULTRAVOX_API_KEY` | Auth for Ultravox API |
| `ULTRAVOX_AGENT_ID` | Which Ultravox agent to use |
| `ULTRAVOX_FROM_NUMBER` | Telnyx number used as caller ID (+15550100000) |
| `AVAILABILITY_WEBHOOK_URL` | n8n.example.com endpoint for calendar slots |
