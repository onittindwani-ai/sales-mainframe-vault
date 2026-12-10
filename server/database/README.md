# Database setup

These files were **rebuilt from the application code**. They were not exported from the original database. Table names, function names, parameters and return shapes follow what the TypeScript calls and reads. Column types, constraints, defaults and the logic inside each function are inferred, so review them before production use.

## Files, in run order

| File | What it does |
| --- | --- |
| `01_tables.sql` | Tables, indexes, triggers and, on Supabase, the public `call recordings` storage bucket |
| `02_functions.sql` | Every function the code calls through `supabase.rpc()`, plus a few helpers |
| `03_security.sql` | Row level security on every table, access for `service_role` only, no function execution for `anon` or `authenticated` |
| `04_example_data.sql` | Neutral example templates, cadences and AI prompts the app needs to start |
| `05_cron.example.sql` | Optional `pg_cron` and `pg_net` jobs, commented out. Fill in your URL and secret first |

All of 01 to 04 can be run again. Existing example rows are not overwritten.

## Run it

**Supabase:** paste 01, 02, 03 and 04 into the SQL editor in that order, or use `psql`:

```
for f in 01_tables 02_functions 03_security 04_example_data; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/$f.sql
done
```

**Plain Postgres (14 or newer):** create the roles first.

```
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
```

The server uses the Supabase JavaScript client, so plain Postgres also needs a PostgREST compatible API in front of it. Call recording upload needs Supabase Storage; without it the code keeps the provider's own recording URL.

03 covers every table and every function in the `public` schema. Use it on a project dedicated to this app, and run it again after adding tables or functions.

## What your own tools must write

The code reads these but does not create them:

- **Main cadence leads:** `outreach_status = 'active'`, `mqlLeadNewOrExisting` of `new` or `existing`, `outreach_plan` and `next_outreach_json` from `POST /api/generate-outreach-plan`, and `next_outreach_at`.
- **Closed lost leads:** `"type of lead" = 'closedLostHubspotList'`, `outreach_status = 'active'`, and the plan from `POST /api/generate-closed-lost-outreach-plan`.
- **Cold SMS leads:** `mqlLeadNewOrExisting` empty, `cold_sms_status = 'active'`, `cold_sms_next_at`, `phone`.
- **No show follow ups:** one `no_show_followups` row per lead, with `followup_plan` set to the response of `POST /api/generate-noshow-plan`.
- **Appointment reminders:** rows in `appointment_confirmations`, written by your attendance service.
- **Email campaign ids:** `instantly_campaign_id` in `mql_email_sequences`.

## Behaviour that was inferred

- No show steps are claimed by advancing `last_followup_step`. A claimed step that fails to send is not retried.
- `emergency_pause_leads` stops the claim functions. Jobs that query `leads` directly (chatback, booking and reminder follow ups) do not check the pause flag.
- No show claims stop on follow up status `completed`, `completed_rebooked`, `booked`, `interested` or `rejected`. The code sends those writes but does not check every result, so confirm them on a test lead.
- The `call recordings` bucket is public because the code uses public URLs. Anyone who has a link can download that call.
- A cold SMS opt out also sets `outreach_status = 'opted_out'`.
- `mql_append_sms_message` and `mql_append_email_message` write a plain text transcript in `conversations`. The AI reply threads live in `mql_conversations`.
- Analytics functions return reasonable columns; no client for them was available to confirm names.
- A lock left behind by a crashed process is not released automatically. Clear `outreach_lock` or `cold_sms_lock` by hand.
- The original may have had a database trigger that synced campaign type to the CRM. It is not rebuilt; the code also updates the CRM directly.

## Test

`tests/smoke.sql` calls every function and checks results. It runs in one transaction and rolls back. Use it on an empty database after 01 to 04:

```
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/tests/smoke.sql
```
