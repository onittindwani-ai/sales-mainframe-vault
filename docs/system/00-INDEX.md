# MQL System — Workflow Documentation Index

All workflows in the {BUSINESS_NAME} MQL outreach system, one file each.

| # | File | Workflow | Trigger |
|---|------|----------|---------|
| 1 | `01-outreach-scheduler.md` | Outreach Scheduler (main orchestrator) | Supabase pg_cron → HTTP POST every 1 min |
| 2 | `02-call-sender.md` | AI Call Sender (Ultravox via Telnyx) | Called by Scheduler on `call_*` steps |
| 3 | `03-sms-sender.md` | Outbound SMS Sender (Telnyx) | Called by Scheduler on `text_*` steps |
| 4 | `04-email-sender.md` | Outbound Email Sender (Instantly) | Called by Scheduler on `email_*` steps |
| 5 | `05-ultravox-webhook.md` | Call Analysis Webhook (Ultravox → server) | HTTP POST from Ultravox when call ends |
| 6 | `06-telnyx-webhook.md` | Inbound SMS Handler (Telnyx → server) | HTTP POST from Telnyx on incoming SMS |
| 7 | `07-instantly-webhook.md` | Inbound Email Reply Handler (Instantly → server) | HTTP POST from Instantly on email reply |
| 8 | `08-ai-reply-engine.md` | AI Reply Engine (SMS + Email conversations) | Called internally by webhook handlers |
| 9 | `09-db-cleanup-job.md` | DB Cleanup / Archive Job | node-cron on server, every 15 days at 3 AM |
| 10 | `10-scheduler-http-trigger.md` | Scheduler HTTP Trigger (pg_cron → server bridge) | Supabase pg_cron fires, pg_net calls endpoint |

## Database Tables Touched by the System

| Table | Purpose |
|---|---|
| `leads` | Master lead record — all state, locks, step pointers |
| `mql_outreach_logs` | One row per outreach attempt (call/sms/email) |
| `mql_sms_sequences` | 7 SMS templates (text_1–text_7) |
| `mql_email_sequences` | 7 email rows → Instantly campaign IDs |
| `mql_cadence_config` | 4-week full schedule JSON |
| `calls_data` | Full call record: transcript, summary, recording URL |
| `conversations` | Per-lead conversation thread (SMS/email messages + call data) |
| `sms_analytics` | Aggregate SMS stats |
| `call_analytics` | Aggregate call stats |