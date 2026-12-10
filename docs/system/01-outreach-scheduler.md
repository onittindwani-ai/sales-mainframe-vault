# Workflow 01 — Outreach Scheduler (Main Orchestrator)

## What It Does
The central engine of the MQL system. Every minute it wakes up, finds leads that are due for their next outreach step, locks them, dispatches the right action (call / SMS / email), then advances each lead to their next scheduled step.

## Where the Code Lives
`src/jobs/outreach-scheduler.ts`

## Trigger
- **Who fires it:** Supabase `pg_cron` (job name: `mql-outreach-scheduler`)
- **Schedule:** Every 1 minute — `* * * * *`
- **How:** pg_cron → pg_net → HTTP POST `https://server.example.com/api/scheduler/run`
- **Auth:** `x-scheduler-secret` header checked against `SCHEDULER_SECRET` env var
- **Note:** Server no longer auto-starts a node-cron — Supabase is the clock

## Step-by-Step Execution

### Step 1 — Lock and Fetch Leads
- Calls DB function `lockAndGetLeads(limit)` (default limit: 10, configurable via `SCHEDULER_LEAD_LIMIT` env var)
- **SQL criteria for eligible leads:**
  - `outreach_status = 'active'`
  - `next_outreach_at <= NOW()`
  - `outreach_lock = false`
  - Lead type IN `('mql', 'mqlHubspotList')`
- Atomically sets `outreach_lock = true` on each fetched lead to prevent duplicate processing
- If zero leads found → exits silently (debug log only)
- If lock query fails → logs error, fires `notifyError()` error alert, exits

### Step 2 — Process All Leads in Parallel
- Calls `Promise.allSettled(leads.map(processLead))` — all leads run concurrently
- `allSettled` means one lead failing does NOT stop others

### Step 3 — Per Lead: Parse the Next Step
Inside `processLead(lead)`:
- Reads `lead.next_outreach_json` (stored as JSON string on the lead row)
- Parses it into an `OutreachStep` object: `{ step: number, action: string, scheduled_at_local: string }`
- **If `next_outreach_json` is null:** logs error, releases lock, logs to `mql_outreach_logs` as `failed`, fires error alert, exits for this lead
- **If JSON is unparseable:** same as above

### Step 4 — Determine Action Type from Step Action String
- Action string pattern determines type via `getActionType()`:
  - `call_1`, `call_2` … `call_7` → type = `'call'`
  - `text_1`, `text_2` … `text_7` → type = `'sms'`
  - `email_1`, `email_2` … `email_7` → type = `'email'`
  - Unknown pattern → defaults to `'call'` with error log

### Step 5 — Dispatch the Action

#### If call:
- Calls `dispatchCall(lead, step)` → internally calls `sendCall()` with retry
- On success: inserts row to `mql_outreach_logs` with `status='sent'`, `action_type='call'`, `ultravox_call_id`

#### If SMS:
- Looks up SMS template from `mql_sms_sequences` table by `step.action` key (e.g. `text_1`)
- **If no template found:** logs `mql_outreach_logs` as `status='skipped'`, skips lead
- Builds template variables from lead fields (name, company, etc.)
- Substitutes variables into message template
- Calls `sendSms(lead, message)` with retry (up to 3 attempts, 5s delay)
- On success: inserts to `mql_outreach_logs` with `status='sent'`, `telnyx_message_id`
- **Special: Telnyx rate limit hit** → releases lock silently, does NOT log as failed, lead retries on next tick

#### If email:
- Looks up email campaign from `mql_email_sequences` table by `step.action` key (e.g. `email_1`)
- **If no campaign ID found:** logs `mql_outreach_logs` as `status='skipped'`, skips lead
- Calls `addLeadToCampaign(lead, campaignId)` with retry
- On success: inserts to `mql_outreach_logs` with `status='sent'`, `instantly_lead_id`

### Step 6 — Advance or Complete the Lead
After successful dispatch:
- Looks at `lead.outreach_plan.full_schedule` for the next step with `step number > current`
- **If next step exists:**
  - Calls `advanceLeadOutreach(leadId, currentAction, nextStepJson, nextScheduledAt)`
  - **DB update on `leads` table:**
    - `next_outreach_json` = JSON of next step
    - `next_outreach_at` = next step's `scheduled_at_local` timestamp
    - `mql_current_step` = next step number
    - `outreach_lock = false` (releases lock)
    - `mql_last_error = null`
- **If no next step (all 21 steps done):**
  - Calls `completeLeadOutreach(leadId, lastAction)`
  - **DB update on `leads` table:**
    - `outreach_status = 'completed'`
    - `mql_completed_at` = NOW()
    - `outreach_lock = false`

### Step 7 — Error Handling
If any unhandled error occurs during dispatch:
- Fires `notifyError()` to error webhook (`ERROR_WEBHOOK_URL`)
- Calls `releaseLeadLock(leadId, errorMessage)` → sets `outreach_lock = false`, `mql_last_error = errorMessage`
- Lead is not advanced — it will be retried on the next tick once the lock is released

## Retry Logic
- Wraps all external service calls in `withRetry(fn, 3 attempts, 5s delay)`
- Exception: `TelnyxRateLimitError` — immediately re-thrown, skips retries, releases lock for next-tick retry

## Database Columns Written

### `leads` table
| Column | Written When | Value |
|--------|-------------|-------|
| `outreach_lock` | Lock/unlock around every processing | `true` while processing, `false` after |
| `next_outreach_json` | After successful dispatch | JSON of next `OutreachStep` |
| `next_outreach_at` | After successful dispatch | Timestamp of next step |
| `mql_current_step` | After successful dispatch | Next step number |
| `outreach_status` | On final step completion | `'completed'` |
| `mql_completed_at` | On final step completion | NOW() |
| `mql_last_error` | On error or lock release | Error message string or null |

### `mql_outreach_logs` table
| Column | Value |
|--------|-------|
| `lead_id` | Lead UUID |
| `action_type` | `'call'` / `'sms'` / `'email'` |
| `sequence_step` | Step action string e.g. `call_1` |
| `status` | `'sent'` / `'failed'` / `'skipped'` |
| `error_message` | Set on failure/skip |
| `ultravox_call_id` | Set on call dispatch |
| `telnyx_message_id` | Set on SMS dispatch |
| `instantly_lead_id` | Set on email dispatch |
| `triggered_at` | NOW() |
