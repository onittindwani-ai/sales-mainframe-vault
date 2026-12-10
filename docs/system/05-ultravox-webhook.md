# Workflow 05 — Call Analysis Webhook (Ultravox → Server)

## What It Does
Receives the webhook Ultravox fires after every call ends. Parses the call result (transcript, summary, duration, recording URL), saves a full record to `calls_data`, updates the `conversations` row, marks the outreach log as answered/no-answer, and advances the lead's `first_call_or_second` flag.

## Where the Code Lives
`src/api/webhooks/ultravox.ts`

## Trigger
- **Who fires it:** Ultravox AI, automatically when a call ends
- **Method:** HTTP POST to `https://server.example.com/webhooks/ultravox`
- **No auth header** — endpoint is publicly reachable (Ultravox does not support custom auth headers)

## Webhook Body Shape
Ultravox sends call data **nested under `body.call`**, not at the top level. The handler uses `flattenBody()` to merge both levels so all field lookups work regardless of nesting.

Example shape:
```json
{
  "event": "call.ended",
  "call": {
    "callId": "uuid",
    "status": "ended",
    "endReason": "hangup",
    "summary": "...",
    "transcript": [...],
    "recordingUrl": "...",
    "durationSeconds": 120,
    "metadata": {
      "lead_row_id": "leads.id UUID",
      "conversations_row_id": "conversations.id UUID",
      "call_type": "initial",
      "double_dial": "false"
    }
  }
}
```

## Step-by-Step Execution

### Step 0 — Respond 200 Immediately
Returns `{ received: true }` with HTTP 200 before any processing. Ultravox does not wait for a response body.

### Step 1 — Parse Key Fields
Calls `flattenBody()` to merge `body` and `body.call` into a single flat map.

Extracts:
- `callId` — from `flat.callId` or `flat.call_id` or `flat.id`
- `status` — from `flat.status` or `flat.callStatus`
- `endReason` — from `flat.endReason` or `flat.end_reason`
- `leadId` — from `metadata.lead_row_id` (PRIMARY) or `flat.external_call_id`
- `conversationsRowId` — from `metadata.conversations_row_id`
- `callType` — from `metadata.call_type` (default: `'initial'`)
- `doubleDial` — from `metadata.double_dial === 'true'`
- `firstCallOrSecond` — `2` if doubleDial, else `1`

Logs the **full raw body** (first 3000 chars) for debugging.

**Branch — No leadId found:**
- Logs warning with received metadata keys
- Returns immediately — nothing is saved

### Step 2 — Parse Call Content
- `transcript` — from `flat.transcript` / `flat.transcriptMessages` / `flat.messages`
  - If array: formatted as `"role: text\nrole: text\n..."` lines
  - If string: used as-is
- `summary` — from `flat.summary` / `flat.callSummary` / `flat.call_summary`
- `recordingUrl` — from `flat.recordingUrl` / `flat.recording_url` / `flat.audioUrl`
- `durationSeconds` — from `flat.durationSeconds` / `flat.duration_seconds` / `flat.duration`

### Step 3 — Fetch Lead Row
Queries `leads` table: `SELECT phone, hubspot_contact_vid WHERE id = leadId`
Gets the phone number and HubSpot VID for later steps.

### Step 4 — Run 3 DB Operations in Parallel (Promise.all)

#### 4a — Insert into `calls_data`
Inserts a new row with:
| Column | Value |
|--------|-------|
| `call_id` | Ultravox call UUID |
| `lead_id` | Lead UUID |
| `conversation_id` | conversations_row_id from metadata |
| `call_transcript` | Formatted transcript string |
| `call_summary` | Summary text |
| `call_status` | status from webhook (e.g. `'ended'`) |
| `call_made_at` | NOW() |
| `called_time` | NOW() |
| `total_duration_seconds` | Duration in seconds |
| `lead_phone_number` | Lead's phone from leads table |
| `call_recording_url` | Recording URL |
| `first_call_or_second` | 1 or 2 |
| `call_type_normal_or_followup` | `'normal'` if callType=`'initial'`, else `'followup'` |

#### 4b — Update `conversations` row
If `conversationsRowId` is not empty:
Updates `conversations` table WHERE `id = conversationsRowId`:
| Column | Value |
|--------|-------|
| `call_transcript` | Formatted transcript |
| `call_summary` | Summary |
| `audio_file_url` | Recording URL |
| `updated_at` | NOW() |

If no `conversationsRowId` → skips with info log.

#### 4c — Update `mql_outreach_logs`
Updates the open outreach log row for this lead:
- `WHERE lead_id = leadId AND action_type = 'call' AND ultravox_call_id IS NULL`
- Sets:
  - `status` = `'sent'` if webhook status is `'ended'`, else `'no_answer'`
  - `ultravox_call_id` = callId

### Step 5 — Mark Lead Ready for Second Call
**Condition:** `doubleDial === false` AND `status === 'ended'`
- Updates `leads` table: `SET first_call_or_second = 2 WHERE id = leadId AND first_call_or_second != 2`
- This flags the lead so the next `call_*` step will be treated as a second call by `sendCall()`

**If doubleDial is true:** skips this step (lead was already on a second call)

### Step 6 — Log to HubSpot (if hubspotVid exists)
Calls `logCallActivity(hubspotVid, { duration, body: summary, status: 'COMPLETED', direction: 'OUTBOUND', subject: 'MQL Outreach Call' })`
Logs as a CRM activity on the HubSpot contact.
If HubSpot call fails → logs error but does NOT fail the whole webhook.

## Database Columns Written

### `calls_data` table — new row inserted
All columns listed in Step 4a above.

### `conversations` table — existing row updated
`call_transcript`, `call_summary`, `audio_file_url`, `updated_at`

### `mql_outreach_logs` table — existing row updated
`status` (sent/no_answer), `ultravox_call_id`

### `leads` table — conditional update
`first_call_or_second = 2` (only after first successful call, not double-dial)
