# {BUSINESS_NAME} MQL — Complete System Truth Document

> Last updated: (see version history)
> Status: full system pause available (SYSTEM_PAUSED env var on the server)
> This document is the single source of truth for every concrete detail in the system.

---

## 1. Phone Numbers & API Credentials (Live Values)

| What | Env Var | Live Value |
|---|---|---|
| MQL + No-show Telnyx from number | `TELNYX_FROM_NUMBER` | **+15550100000** |
| Ultravox from number (MQL + No-show) | `ULTRAVOX_FROM_NUMBER` | **+15550100000** (same line) |
| MQL Ultravox agent | `ULTRAVOX_AGENT_ID` | in server `.env` |
| No-show Ultravox agent | `NOSHOW_ULTRAVOX_AGENT_ID` | **00000000-0000-0000-0000-000000000205** |
| No-show Instantly campaign | `NOSHOW_INSTANTLY_CAMPAIGN_ID` | **00000000-0000-0000-0000-000000000196** |
| Closed-lost Telnyx from | `CLOSED_LOST_TELNYX_FROM_NUMBER` | in server `.env` |
| Cold SMS Telnyx from | `COLD_SMS_TELNYX_FROM_NUMBER` | in server `.env` |
| Supabase project | — | **{SUPABASE_PROJECT_ID}** |
| Server domain | — | **server.example.com** |
| Server process | — | PM2: `outreach-server` |

---

## 2. Outreach Time Window (UNIVERSAL — All Campaigns)

**File:** `src/utils/sms-window.ts`

- **Window:** 10:00 AM – 6:00 PM **business local time ({BUSINESS_TIMEZONE})**
- **Days:** Monday – Friday only (Saturday/Sunday = no sends)
- **Applies to:** MQL calls, MQL SMS, No-show calls, No-show SMS, Cold SMS, Closed-Lost — everything
- **Gate functions:**
  - `isWithinSmsWindow()` → SMS gate
  - `isWithinCallWindow()` → Call gate
  - Both are identical: `hour >= 10 && hour < 18`, Mon–Fri

If a scheduler tick fires outside this window, it logs and returns immediately — the lead keeps its lock-free state and the next in-window tick picks it up.

---

## 3. Telnyx SMS Rate Limiting

**File:** `src/services/sms.ts`

| Config | Value |
|---|---|
| Hard limit | **2 messages per 60-second window** per number (Telnyx Long Code limit) |
| Window | 60,000ms rolling window |
| Behavior when limit hit | Message is **queued internally — never dropped** |
| Queue processing | Automatically resumes when a slot opens (timer-based, +100ms buffer) |
| Error thrown? | **No** — `TelnyxRateLimitError` is now deprecated. `sendSms()` enqueues and resolves when sent |

**How it works:**
1. `sendSms()` checks available slots in the rolling 60s window
2. If slot available → consume token synchronously → call `rawSendSms()` immediately
3. If rate limited → add to in-process queue → schedule timer for when slot opens → resolve Promise only when actually sent
4. **Messages are NEVER silently dropped** — they wait in queue until Telnyx accepts them

**What happens to a lead if their SMS is queued:**
The `sendNoshowSms` / `dispatchSms` call awaits the Promise, so it naturally blocks until the message goes through. The scheduler lock stays held during this time.

---

## 4. MQL Outreach Scheduler — Retry Logic

**File:** `src/jobs/outreach-scheduler.ts`

| Config | Value |
|---|---|
| `MAX_RETRY_ATTEMPTS` | **3 attempts** |
| `RETRY_DELAY_MS` | **5,000ms (5 seconds)** between attempts |
| `INTER_LEAD_DELAY_MS` | **3,000ms** between processing each lead (configurable via env) |
| `SCHEDULER_LEAD_LIMIT` | **10 leads per tick** (configurable via env) |

**`withRetry()` behavior:**
- Wraps every outbound call: `sendCall()`, `sendSms()`, `addLeadToCampaign()`, `getOrGenerateSmsSequence()`
- Attempt 1 fails → wait 5s → attempt 2 → wait 5s → attempt 3 → throw
- **HTTP 400 = permanent failure** (bad phone number, invalid input) → skips all retries immediately, marks lead `outreach_status = 'error'`, releases lock
- Telnyx rate-limit hits are now queue-based (not errors), so `withRetry` rarely sees them

**MQL daily call limit:** Max 2 calls per lead per day (scheduled + double-dial combined) — `countCallsToday()` checks `all_calls_sent_timestamps`
**MQL daily SMS limit:** Max 1 initial outbound SMS per lead per day — `isSameDayUTC(lead.last_sms_sent)` check

---

## 5. No-show Calls — Retry Logic

**File:** `src/services/noshow-calls.ts`

No-show calls do NOT use `withRetry()`. They use a manual single-retry:

| Condition | Action |
|---|---|
| Retryable error (rate limit, 429, 503, timeout, busy, throttle keywords) | Wait **30 seconds**, retry **once** |
| Non-retryable error | Throw immediately |
| HTTP 400 | Throw immediately (permanent failure) |

So no-show calls get **2 total attempts max** (1 + 1 retry after 30s).

---

## 6. MQL Cadence (21-step, 4-week)

**Stored in:** `mql_cadence_config` table, cadence_name = `mql_standard`

7 calls + 7 SMS + 7 emails over 4 weeks.

- **Call sequences:** AI-generated per lead, stored in `generated_sequences` table
- **SMS sequences:** `mql_sms_sequences` table (7 templates, editable via admin panel)
- **Email sequences:** `mql_email_sequences` table → maps step keys to Instantly campaign IDs
- **SMS steps used:** `text_1`, `text_2`, `text_3` (text_4 through text_7 are skipped — AI generation only covers 3)
- **Eligibility:** `outreach_status = 'active'`, `next_outreach_at <= NOW()`, `outreach_lock = false`, lead type IN `('mql', 'mqlHubspotList')`

---

## 7. No-show Cadence (6-step — NEWLY OVERHAULED)

**Stored in:** `mql_cadence_config` table, cadence_name = `noshow_standard`

| Step | Day | Type | Action |
|---|---|---|---|
| 1 | Day 1 | **VM Call 1** | Ultravox call with `voicemail_to_leave = voicemail_1_text` (AI-generated) |
| 2 | Day 1 | **SMS 1** | AI-generated SMS; also triggers Instantly enrollment (email_1 sends Day 2 via campaign delay) |
| 3 | Day 3 | **Ghost Call** | Ultravox call with `voicemail_to_leave = ''` (agent hangs up silently on VM detection) |
| 4 | Day 3 | **SMS 2** | AI-generated SMS |
| 5 | Day 4 | **VM Call 2** | Ultravox call with `voicemail_to_leave = voicemail_2_text` (AI-generated) |
| 6 | Day 4 | **SMS 3** | AI-generated SMS |

**Email enrollment:** Happens at SMS 1 (Step 2, attempt = 1). Instantly campaign has a 1-day start delay configured, so `email_1` lands on Day 2 and `email_2` follows per campaign schedule.

**stepNumberToAttempt map:** `{ 2: 1, 4: 2, 6: 3 }` — maps step number to SMS attempt index

---

## 8. No-show AI Sequence Generation

**File:** `src/services/noshow-sequence-generator.ts`
**DB Table:** `no_show_ai_prompts`

Three prompt types, all stored in `no_show_ai_prompts`:

| Type | DB Row | What it generates | Output format |
|---|---|---|---|
| `noshow_sms_sequence` | ✅ Exists | 3 personalized SMS messages | `{"sequence":{"sms_1":{"body":"..."},"sms_2":{"body":"..."},"sms_3":{"body":"..."}}}` |
| `noshow_email_sequence` | ✅ Exists (updated to 2 emails) | 2 email subject+body pairs | `{"sequence":{"email_1":{"subject":"...","body":"..."},"email_2":{"subject":"...","body":"..."}}}` |
| `noshow_voicemail_sequence` | ✅ Exists (NEW) | 2 voicemail scripts | `{"sequence":{"vm_1":{"script":"..."},"vm_2":{"script":"..."}}}` |

**Generation is lazy + cached:**
- Triggered on first call (Step 1, VM call) or first SMS (Step 2), whichever comes first
- Checks `no_show_followups` row: if `sms_generation_status = 'completed'` AND `email_generation_status = 'completed'` AND `voicemail_1_text IS NOT NULL` → returns cached values
- 3 parallel AI calls made simultaneously (SMS, email, voicemail prompts)
- 4 parallel Supabase/HubSpot fetches (meeting context + 3 prompt templates)
- All personalization variables injected via `{{variable_name}}` template syntax
- Results saved to `no_show_followups` table row

**Variables injected into prompts:** `first_name`, `last_name`, `company_name`, `email`, `website`, `location`, `appointment_booked_for`, `appointment_date`, `meeting_host_name`, `meeting_location`, `hubspot_contact_summary`, `rep_name` (SMS/voicemail only)

---

## 9. No-show DB Columns Updated

**Table: `no_show_followups`**

| Column | Set when |
|---|---|
| `sms_1`, `sms_2`, `sms_3` | Sequence generation |
| `email1_subject`, `email1_body`, `email2_subject`, `email2_body` | Sequence generation |
| `voicemail_1_text`, `voicemail_2_text` | Sequence generation (NEW) |
| `sms_generation_status` | `'completed'` or `'failed'` after generation |
| `email_generation_status` | `'completed'` or `'failed'` after generation |
| `sequences_generated_at` | ISO timestamp when generation completed |
| `instantly_enrolled` | `true` after Instantly enrollment |
| `last_followup_step` | Updated on every call dispatch |
| `last_followup_at` | ISO timestamp of last action |
| `status` | `'call_in_progress'` during call; `'completed_rebooked'` if lead has future appointment |
| `n8n_noshow_followupcall_sending_execution_id` | Ultravox `callId` after call dispatched |

**Table: `leads`** (no-show related updates)

| Column | Set when |
|---|---|
| `lead_campaign_type` | Set to `'Outbound No-Show Campaign'` on Step 1 call (idempotent) |
| `appointment_noshow_followup_sequence_active` | Set to `true` when hubspot_meeting_id is confirmed |

**Table: `call_analytics`** — row inserted on every no-show call dispatch

**Table: `conversations`** — `all_messages_content` appended on every no-show SMS sent

---

## 10. HubSpot Updates — No-show

| Event | `outbound_contact_status` value |
|---|---|
| Step 1 call fires (VM Call 1) | `No-show VM Call 1 — Initiated` |
| Step 3 call fires (Ghost Call) | `No-show Ghost Call — Initiated` |
| Step 5 call fires (VM Call 2) | `No-show VM Call 2 — Initiated` |
| SMS attempt 1 (Step 2) | `No-show SMS Follow-up 1` + `outbound_campaign = Outbound No-Show Campaign` |
| SMS attempt 2 (Step 4) | `No-show SMS Follow-up 2` |
| SMS attempt 3 (Step 6) | `No-show SMS Follow-up 3` |
| Instantly enrolled (Step 2) | `No-show Email Enrolled` |
| Lead rebooked (future appt detected) | `No-show Rebooked` |

---

## 11. No-show Guards & Safety Checks

**Rebooked guard (`noshow-followup.ts`):**
- Before every SMS, checks if `appointment_booked_for` is in the future
- If yes → sets `no_show_followups.status = 'completed_rebooked'`, updates HubSpot, **returns without sending**

**Email replied guard:**
- If `email_replied_to = true` → skip SMS entirely

**SMS window gate:**
- `isWithinSmsWindow()` checked at the top of every `processNoshowFollowups()` tick
- Outside 10am–6pm {BUSINESS_TIMEZONE} Mon–Fri → no SMS sent

**Call window gate:**
- Equivalent gate in the no-show calls processor

**System guard (double-lock):**
- `assertSystemActive()` called immediately before every Telnyx/Ultravox/Instantly API call
- If `SYSTEM_PAUSED=true` in `.env` → throws `SystemPausedError`, nothing goes out
- Set to `true` only when everything must be paused

---

## 12. Instantly Enrollment — No-show

**File:** `src/services/noshow-emails.ts`

- Campaign ID: `NOSHOW_INSTANTLY_CAMPAIGN_ID` = **00000000-0000-0000-0000-000000000196**
- Enrolled at: **SMS attempt 1 (Step 2, Day 1)**
- Custom variables passed: `email1subject`, `email1body`, `email2subject`, `email2body`
- `skip_if_in_campaign: true` — won't double-enroll if already in campaign
- `skip_if_in_list: true`
- `skip_if_in_workspace: false`
- Campaign has 1-day start delay → `email_1` arrives Day 2, `email_2` per campaign schedule

---

## 13. MQL Sequence Prompts (Stored in DB)

**MQL SMS:** `mql_sms_sequences` table — 7 rows, one per step (`text_1` through `text_7`), editable via admin panel. Only `text_1`–`text_3` are actually used by current AI generation model.

**MQL Email:** `mql_email_sequences` table — rows map step keys to Instantly campaign IDs.

**No-show prompts:** `no_show_ai_prompts` table:
- `noshow_sms_sequence` — generates 3 SMS
- `noshow_email_sequence` — generates 2 emails (was 3, updated to 2)
- `noshow_voicemail_sequence` — generates 2 voicemail scripts (NEW)

**RULE:** Any prompt changes must be updated BOTH in the DB (`no_show_ai_prompts` / `mql_sms_sequences`) AND in the corresponding local markdown files in `Ultravox Prompts/`. DB is authoritative at runtime.

---

## 14. pg_cron Jobs — Current State

All jobs are **active = false** (full pause). System guard adds a second layer.

| Job | ID | Schedule | Status |
|---|---|---|---|
| `mql-outreach-scheduler` | 8 | every 1 min | Per `active` flag |
| `booking-followup-every-30-min` | 9 | every 30 min | Per `active` flag |
| `chatback-followup-every-hour` | 10 | every 1 hr | Per `active` flag |
| `db-cleanup-every-15-days` | 11 | every 15 days | Per `active` flag |
| `appointment-reminder-scheduler` | 19 | every 5 min | Per `active` flag |
| `appointment-sms-reminders` | 21 | every 5 min | Per `active` flag |
| `cold-sms-scheduler-every-min` | 13 | every 1 min | Per `active` flag (cold campaign) |
| `cold-sms-chatback-followup` | 14 | every 5 min | Per `active` flag (cold campaign) |
| `closed-lost-scheduler-every-min` | 17 | every 1 min | Per `active` flag (closed-lost campaign) |
| `closed-lost-chatback-followup-hourly` | 18 | every 1 hr | Per `active` flag (closed-lost campaign) |
| `send-lead-webhooks-every-minute` | 1 | every 1 min | Per `active` flag |
| `sync_leadlist_every_minute` | 3 | every 1 min | Per `active` flag |
| `attendance-confirmation-sms` | 4 | every 1 min | Per `active` flag |
| `attendance-confirmation-call` | 5 | every 1 min | Per `active` flag |
| `attendance-mark-no-shows` | 6 | every 1 hr | Per `active` flag |
| `attendance-cleanup-stale-locks` | 7 | every 5 min | Per `active` flag |

| `noshow-sms-every-minute` | 22 | every 1 min | Per `active` flag |
| `noshow-calls-every-minute` | 23 | every 1 min | Per `active` flag |

To enable on resume: `SELECT cron.alter_job(22, active := true); SELECT cron.alter_job(23, active := true);`

---

## 15. Things Correctly Handled ✅

- Telnyx 2 msg/min rate limit → internal queue, messages never dropped
- Ultravox rate limit / 429 / 503 → 30s wait, 1 retry (no-show); or withRetry 3× at 5s (MQL)
- HTTP 400 from Ultravox/Telnyx → permanent failure, skip all retries, mark lead errored
- Outreach window enforced → nothing sends outside 10am–6pm {BUSINESS_TIMEZONE} Mon–Fri
- System guard → `SYSTEM_PAUSED=true` blocks ALL outbound at code level (Telnyx, Ultravox, Instantly)
- No-show rebooked detection → future `appointment_booked_for` stops follow-up silently
- Email replied guard → `email_replied_to = true` stops SMS sequence
- Outreach lock → always released on both success AND error paths
- Campaign tagging → `lead_campaign_type = 'Outbound No-Show Campaign'` set idempotently on Step 1
- Voicemail generation is lazy-cached → generated once, reused on all subsequent steps
- Ghost call (Step 3) → `voicemail_to_leave = ''` → Ultravox agent hangs up silently on VM detection
- Instantly enrollment → at SMS attempt 1, with `skip_if_in_campaign: true` guard
- HubSpot sync for every outbound action (call, SMS, enrollment, rebook) — all non-fatal
- MQL max 2 calls/day per lead + max 1 SMS/day per lead guards

---

## 16. Things Still Needed / Open Items ⚠️

| Item | Status | Notes |
|---|---|---|
| No-show cron jobs (`noshow-calls-every-minute`, `noshow-sms-every-minute`) | **Must be CREATED on resume** | Use `cron.schedule()` in Supabase — they don't exist yet |
| System resume | **Needs owner approval** | See Emergency Pause doc for exact resume order |
| Instantly campaign 1-day start delay | **Must verify in Instantly dashboard** | Campaign `00000000-0000-0000-0000-000000000196` needs 1-day delay configured for Day 2 email timing to work |
| Cold campaign | **Enable only after approval** | Needs sign-off first |
| Closed-lost campaign | **Keep paused** | Activate separately |
| n8n MQL lead creation | **Verify current state on resume** | |
| Instantly MQL email campaigns  | **Can be paused manually in dashboard** | Un-pause on resume |

---

## 17. Key File Map

| File | Purpose |
|---|---|
| `src/jobs/outreach-scheduler.ts` | MQL main cron scheduler — lock/process/unlock loop |
| `src/jobs/noshow-call-scheduler.ts` | No-show calls cron (calls `processNoshowCalls`) |
| `src/services/noshow-followup.ts` | No-show SMS processor |
| `src/services/noshow-calls.ts` | No-show call dispatcher (Ultravox) |
| `src/services/noshow-sequence-generator.ts` | Lazy AI generation of SMS + email + voicemail sequences |
| `src/services/noshow-emails.ts` | Instantly enrollment for no-show |
| `src/services/sms.ts` | Telnyx SMS + internal rate-limit queue |
| `src/services/calls.ts` | Ultravox MQL call dispatcher |
| `src/utils/sms-window.ts` | Outreach window gate (10am–6pm {BUSINESS_TIMEZONE} Mon–Fri) |
| `src/utils/system-guard.ts` | Hard kill-switch (`assertSystemActive`) |
| `src/utils/error-handler.ts` | `notifyError()` → POSTs to Outbound error webhook |
| `src/db/noshow-sequences.ts` | DB layer for `no_show_ai_prompts` + `no_show_followups` |
| `{BUSINESS_NAME}/Emergency Pauses/EMERGENCY PAUSE — Full System Halt Plan.md` | Full pause/resume instructions |
| `{BUSINESS_NAME}/No-Show Cadence — Implementation Plan.md` | No-show cadence spec |
