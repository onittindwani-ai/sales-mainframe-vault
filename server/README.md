# Outbound outreach server

A multi channel outbound system: AI voice calls, SMS, email and meeting booking, built on Supabase, Ultravox, Telnyx, Instantly, Cal.com and HubSpot.

## What this is

This is the code of a real system from a real project, with the client details removed. Names, prompts, message templates, IDs and URLs are neutral placeholders. The database was **rebuilt from the code**, not exported, so review it before you rely on it.

**It has not been run against live providers.** The dependencies were not installed and the build was not run while preparing this copy. Treat it as a reference codebase to finish and test, not a product to switch on. Read `KNOWN-ISSUES.md` first.

You are responsible for consent, calling and messaging laws, opt out handling and honest AI disclosure where you operate.

## Four questions to answer before you build

1. Where do the leads come from?
2. What makes a lead qualified?
3. What happens after each call outcome?
4. When does a human take over?

## Setup, in this order

1. **Database.** Run the files in `database/` as described in `database/README.md`. Replace the example templates and prompts.
2. **Environment.** Copy `.env.example` to `.env` and fill it in. Set `SYSTEM_PAUSED=true` until you have tested with your own phone and inbox.
3. **Install.** `npm install`
4. **Build.** `npm run build`
5. **Start.** `npm start` (port 3001 unless `PORT` is set). `GET /health` should answer.
6. **Cron.** Only after testing, use `database/05_cron.example.sql` to call the scheduler routes.

## Secrets (an empty value refuses the request)

| Routes | Send | Env var |
| --- | --- | --- |
| `/api/scheduler/*` | header `x-scheduler-secret` | `SCHEDULER_SECRET` |
| `/api/generate-noshow-plan` | `Authorization: Bearer` | `NOSHOW_PLAN_API_KEY` |
| all other `/api/*` except `/api/health` | header `x-admin-secret` | `ADMIN_SECRET` |
| `/webhooks/pause-lead`, `/webhooks/resume-lead` | header `x-api-key` | `PAUSE_LEAD_API_KEY` |
| all other `/webhooks/*`, including `/webhooks/tools/*` | header `x-webhook-secret`, or `?token=` on the URL | `WEBHOOK_SECRET` |

Add the secret to every webhook and tool URL you configure at your providers, or they will be refused. Use long random values.

## Voice agent prompt

The prompt of each voice agent lives in your voice provider, not in this repo. Yours should:

- include `{{disclosure_rule}}` (the server passes it with each call), or say it directly: "If anyone asks whether you are a person, a bot or an AI, say that you are an automated assistant."
- explain the offer, ask a few qualification questions and aim for a booked meeting
- use the booking tools under `/webhooks/tools/`
- stop and accept at once when someone asks not to be contacted
- not turn a booked lead's next call into a second pitch

## Sending hours

All scheduled calls and texts use one window: 10 AM to 6 PM, Monday to Friday, in `BUSINESS_TIMEZONE` (`src/utils/sms-window.ts`). Change it to match your rules. A typed opt out such as STOP is recorded at any hour.

Call and message prompts are in `../prompts/`, workflows in `../workflows/` and the dashboard in `../dashboard/`.
