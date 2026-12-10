# Workflow 03 — Outbound SMS Sender (Telnyx)

## What It Does
Sends a personalised outbound SMS to a lead via the Telnyx API using a template fetched from the database.

## Where the Code Lives
`src/services/sms.ts` — `sendSms(lead, message)`
`src/jobs/outreach-scheduler.ts` — `dispatchSms(lead, step)` (template fetch + variable substitution happens here before calling sendSms)

## Trigger
Called by the Outreach Scheduler when the current step action matches `text_*` (text_1 through text_7).

## Step-by-Step Execution

### Step 1 — Fetch SMS Template (in dispatchSms)
- Queries `mql_sms_sequences` table by `sequence_key = step.action` (e.g. `text_1`)
- **Branch A — No template found:**
  - Logs warning
  - Inserts `mql_outreach_logs` row: `status='skipped'`, `error_message='No SMS sequence found for key: text_X'`
  - Returns early — lead is NOT advanced, NOT locked again
- **Branch B — Template found:** continues

### Step 2 — Build and Substitute Template Variables (in dispatchSms)
- Calls `buildTemplateVars(lead)` → builds map of `{ first_name, last_name, company_name, phone, email, ... }` from lead fields
- Calls `substituteVariables(template, vars)` → replaces `{{first_name}}` style placeholders in the message template
- Result is the final personalised message string

### Step 3 — Rate Limit Check (in sendSms, BEFORE API call)
- Enforces Telnyx Long Code limit: **max 2 messages per 60-second rolling window**
- Maintained as an in-process array `_smsSentTimestamps[]`
- `consumeSmsToken()`:
  1. Evicts timestamps older than 60 seconds
  2. If current count >= 2 → throws `TelnyxRateLimitError` immediately (no API call made)
  3. Otherwise pushes current timestamp and continues

### Step 4 — POST to Telnyx API
`POST https://api.telnyx.com/v2/messages`
- Body: `{ to: lead.phone, from: TELNYX_FROM_NUMBER, text: message, messaging_profile_id: TELNYX_MESSAGING_PROFILE_ID }`
- Header: `Authorization: Bearer TELNYX_API_KEY`
- Timeout: 10 seconds

**If API call fails:**
- **Branch — Payment/billing error** (HTTP 402, error codes 10011/10012/10013/40002, or keywords payment/billing/suspended):
  - Fires `notifyError()` alert with full Telnyx error detail
  - Then throws — lead will be marked failed
- **Branch — Other error:** throws generic error

### Step 5 — Return Message ID
Extracts `data.id` from Telnyx response.
Returns: `{ messageId, telnyxMessageId }`

### Step 6 — Log to mql_outreach_logs (back in dispatchSms)
Inserts row: `status='sent'`, `action_type='sms'`, `sequence_step=step.action`, `telnyx_message_id`

## Rate Limit Handling in Scheduler
If `TelnyxRateLimitError` is thrown:
- Scheduler catches it specifically
- Calls `releaseLeadLock(leadId)` → sets `outreach_lock=false`, does NOT set error
- Does NOT insert a failed log row
- Lead will be picked up again on the next 1-minute tick

## Database Columns Written

### `mql_outreach_logs` table
| Column | Value |
|--------|-------|
| `lead_id` | Lead UUID |
| `action_type` | `'sms'` |
| `sequence_step` | e.g. `text_1` |
| `status` | `'sent'` or `'skipped'` |
| `telnyx_message_id` | Telnyx message ID on success |
| `error_message` | Set when skipped (no template) |
| `triggered_at` | NOW() |

### `leads` table (via advanceLeadOutreach after successful dispatch)
| Column | Value |
|--------|-------|
| `next_outreach_json` | Next step JSON |
| `next_outreach_at` | Next step timestamp |
| `mql_current_step` | Next step number |
| `outreach_lock` | `false` |

## Key Env Vars
| Var | Purpose |
|-----|---------|
| `TELNYX_API_KEY` | Auth for Telnyx API |
| `TELNYX_FROM_NUMBER` | Outbound SMS number (Long Code) |
| `TELNYX_MESSAGING_PROFILE_ID` | Telnyx messaging profile |
