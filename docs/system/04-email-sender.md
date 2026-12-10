# Workflow 04 — Outbound Email Sender (Instantly)

## What It Does
Adds a lead to an Instantly email campaign. Instantly handles all the actual email sending, sequencing, and tracking. This workflow just registers the lead in the right campaign.

## Where the Code Lives
`src/services/emails.ts` — `addLeadToCampaign(lead, campaignId)`
`src/jobs/outreach-scheduler.ts` — `dispatchEmail(lead, step)` (campaign ID lookup happens here)

## Trigger
Called by the Outreach Scheduler when the current step action matches `email_*` (email_1 through email_7).

## Step-by-Step Execution

### Step 1 — Fetch Campaign ID (in dispatchEmail)
- Queries `mql_email_sequences` table by `sequence_key = step.action` (e.g. `email_1`)
- **Branch A — No row found OR `instantly_campaign_id` is null/empty:**
  - Logs warning
  - Inserts `mql_outreach_logs`: `status='skipped'`, `error_message='No campaign_id for email sequence: email_X'`
  - Returns early — lead is NOT advanced
- **Branch B — Campaign ID found:** continues with the campaign ID string

### Step 2 — POST to Instantly API (in addLeadToCampaign)
`POST https://api.instantly.ai/api/v2/leads`
- Header: `Authorization: Bearer YOUR_SECRET`
- Timeout: 10 seconds
- Body:
  ```json
  {
    "email": "lead.email",
    "first_name": "first word of contact_name",
    "last_name": "remaining words of contact_name",
    "company_name": "lead.company_name",
    "campaign_id": "campaign UUID from mql_email_sequences"
  }
  ```

**If API call fails:** throws error → scheduler catches, logs `mql_outreach_logs` as `failed`, fires `notifyError()`

### Step 3 — Return Lead ID
Extracts `id` or `lead_id` from Instantly response.
Returns: `{ leadId, instantlyLeadId }`

### Step 4 — Log to mql_outreach_logs (back in dispatchEmail)
Inserts row: `status='sent'`, `action_type='email'`, `sequence_step=step.action`, `instantly_lead_id`

## Database Columns Written

### `mql_outreach_logs` table
| Column | Value |
|--------|-------|
| `lead_id` | Lead UUID |
| `action_type` | `'email'` |
| `sequence_step` | e.g. `email_1` |
| `status` | `'sent'` or `'skipped'` |
| `instantly_lead_id` | Instantly's lead ID on success |
| `error_message` | Set when skipped |
| `triggered_at` | NOW() |

### `leads` table (via advanceLeadOutreach after success)
| Column | Value |
|--------|-------|
| `next_outreach_json` | Next step JSON |
| `next_outreach_at` | Next step timestamp |
| `mql_current_step` | Next step number |
| `outreach_lock` | `false` |

## Key Env Vars
| Var | Purpose |
|-----|---------|
| `INSTANTLY_API_KEY` | Auth for Instantly API |

## Note on Campaign IDs
Campaign IDs are NOT in env vars. They are stored in the `mql_email_sequences` table and managed via the admin panel at `/admin/sequences`. Each email step (email_1 through email_7) maps to a different Instantly campaign UUID.
