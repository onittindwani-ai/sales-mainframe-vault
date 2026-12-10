# Workflow 10 — Scheduler HTTP Trigger (Supabase pg_cron → Server Bridge)

## What It Does
The bridge that connects Supabase's pg_cron clock to the server's scheduler logic. Every minute Supabase fires an HTTP POST to this endpoint, which authenticates the request and runs one scheduler tick.

## Where the Code Lives
`src/api/admin/scheduler-trigger.ts` — endpoint handler
`src/api/router.ts` — route: `POST /api/scheduler/run`

## Supabase Side (pg_cron job)
- **Job name:** `mql-outreach-scheduler`
- **Project:** {BUSINESS_NAME} (`{SUPABASE_PROJECT_ID}`)
- **Schedule:** `* * * * *` (every 1 minute)
- **Mechanism:** pg_cron fires → pg_net makes HTTP POST → server endpoint
- **URL called:** `https://server.example.com/api/scheduler/run`
- **Header sent:** `x-scheduler-secret: <secret>`
- **Body:** `{}`

To view or modify this job in Supabase:
```sql
SELECT * FROM cron.job WHERE jobname = 'mql-outreach-scheduler';
-- To pause:
UPDATE cron.job SET active = false WHERE jobname = 'mql-outreach-scheduler';
-- To resume:
UPDATE cron.job SET active = true WHERE jobname = 'mql-outreach-scheduler';
-- To delete:
SELECT cron.unschedule('mql-outreach-scheduler');
```

## Server Side (endpoint)

### Step 1 — Authenticate
Reads `req.headers['x-scheduler-secret']`.
Compares to `process.env.SCHEDULER_SECRET`.
**Branch — Mismatch or missing secret:**
- Logs warning with requester IP
- Returns HTTP 401 `{ success: false, error: 'Unauthorized' }`
- Nothing runs

**Branch — Authenticated:** continues

### Step 2 — Respond 200 Immediately
Returns `{ success: true, triggered_at: ISO }` before running the scheduler.
pg_net is fire-and-forget — it does not wait for or process the response body.

### Step 3 — Run Scheduler Tick
Calls `runScheduler()` (Workflow 01 — full outreach scheduler logic).
Runs asynchronously after the response has already been sent.

### Step 4 — Log Completion or Error
- On success: logs `scheduler-trigger: tick complete`
- On error: logs `scheduler-trigger: tick error` with error message. Does NOT re-throw (the response is already sent).

## Key Env Vars
| Var | Purpose |
|-----|---------|
| `SCHEDULER_SECRET` | Shared secret between Supabase pg_cron and server. Set in server `.env`. Value in pg_cron SQL must match exactly. |

## What Happens if the Server is Down
- pg_cron fires every minute regardless
- pg_net HTTP POST fails silently (connection refused)
- No log is written anywhere for missed ticks
- When server comes back up, next tick runs normally
- Leads that were due during downtime will be picked up on the next successful tick (their `next_outreach_at` is in the past and `outreach_lock = false`)
