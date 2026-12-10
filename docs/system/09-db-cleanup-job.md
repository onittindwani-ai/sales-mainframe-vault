# Workflow 09 — DB Cleanup / Archive Job

## What It Does
Periodically archives old outreach log rows from `mql_outreach_logs` to keep the table lean. Posts a summary notification after each run.

## Where the Code Lives
`src/jobs/db-cleanup.ts`

## Trigger
- **Type:** node-cron running on the server (this one stays on the server — not moved to Supabase)
- **Schedule:** `0 3 */15 * *` — runs at 3:00 AM every 15 days
- Starts when the server boots via `startDbCleanupJob()` in `src/index.ts`

## Step-by-Step Execution

### Step 1 — Call Archive RPC
Calls Supabase RPC `mql_archive_old_logs(p_days_old: N)`.
Default: archives rows older than **90 days** (configurable via `CLEANUP_ARCHIVE_DAYS` env var).

**Branch — RPC error:**
- Logs error
- Fires `notifyError({ type: 'DbCleanupFailed' })` to error webhook
- Returns without posting summary

**Branch — Success:**
Returns count of archived rows.

### Step 2 — Post Summary Notification
POSTs to `ERROR_WEBHOOK_URL` with:
```
Subject: "Coded MQL - DB Cleanup Summary"
Body:
  DB cleanup completed.
  Archived {N} log rows older than {days} days.
  Timestamp: {ISO}
  Env: production
```
If webhook URL not set → logs warning, skips.

## Database Columns Written / Affected

### `mql_outreach_logs` table
RPC `mql_archive_old_logs` deletes or archives rows where `triggered_at < NOW() - INTERVAL '{days} days'`.
Exact archive behaviour (delete vs move to archive table) is defined in the RPC function in Supabase.

## Key Env Vars
| Var | Purpose | Default |
|-----|---------|---------|
| `CLEANUP_ARCHIVE_DAYS` | Age threshold for archiving logs | `90` |
| `ERROR_WEBHOOK_URL` | Where to POST the summary | Required |
