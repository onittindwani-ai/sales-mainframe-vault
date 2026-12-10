# API Call Reference — Telnyx SMS & Instantly Email

All outbound API calls made by the MQL server, organized by campaign type.

---

## TELNYX — SMS Sending

**Endpoint (same for every campaign):**
```
POST https://api.telnyx.com/v2/messages
Authorization: Bearer {TELNYX_API_KEY}
```

**Rate limit enforced in-process:** 2 messages / minute / number (Telnyx Long Code hard limit).  
Each campaign type has its own internal sliding-window queue so campaigns don't interfere with each other.

---

### 1. MQL Campaign SMS

**Service:** `src/services/sms.ts` → `rawSendSms()`  
**Used by:** MQL outreach scheduler (steps text_1 → text_7), no-show followup scheduler

```json
POST https://api.telnyx.com/v2/messages
{
  "to":                   "+1{lead_phone}",
  "from":                 "{TELNYX_FROM_NUMBER}",
  "text":                 "{ai_generated_sms_body}",
  "messaging_profile_id": "{TELNYX_MESSAGING_PROFILE_ID}"
}
```

**Env vars:**
- `TELNYX_FROM_NUMBER`
- `TELNYX_MESSAGING_PROFILE_ID`
- `TELNYX_API_KEY`

**Phone normalisation applied before send:**
- Strips non-digit chars → if 10 digits → prepends `+1` → final E.164 format
- Rejects numbers shorter than 10 digits with an error (no silent drop)

**Rate-limit behaviour:** If the 2/min window is full, the message is queued in-memory and sent automatically as soon as a slot opens. The Promise resolves only when the message has actually been sent (never silently dropped).

---

### 2. No-Show Campaign SMS

**Service:** `src/services/noshow-followup.ts` → calls `sendSms()` from `src/services/sms.ts`  
**Uses the exact same Telnyx call as MQL above** (same from number, same profile, same queue).

```json
POST https://api.telnyx.com/v2/messages
{
  "to":                   "+1{lead_phone}",
  "from":                 "{TELNYX_FROM_NUMBER}",
  "text":                 "{ai_generated_noshow_sms_body}",
  "messaging_profile_id": "{TELNYX_MESSAGING_PROFILE_ID}"
}
```

**Triggered at:** SMS steps 1–3 out of the 10-step no-show sequence (steps 2, 4, 7 in the full plan map to attempt 1, 2, 3).

---

### 3. Closed-Lost Campaign SMS

**Service:** `src/services/closed-lost-sms.ts` → `rawSendClosedLostSms()`  
**Used by:** Closed-lost scheduler (steps text_1 → text_4)

```json
POST https://api.telnyx.com/v2/messages
{
  "to":                   "+1{lead_phone}",
  "from":                 "{CLOSED_LOST_TELNYX_FROM_NUMBER}",
  "text":                 "{ai_generated_cl_sms_body}",
  "messaging_profile_id": "{CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID}"
}
```

**Env vars:**
- `CLOSED_LOST_TELNYX_FROM_NUMBER`
- `CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID`
- `TELNYX_API_KEY` (shared)

**Daily limit:** 1 SMS per lead per day (scheduler defers to next day if already sent today).  
**Own rate-limit queue:** Same 2/min sliding-window, isolated from MQL/cold queues.

---

### 4. Cold SMS Campaign

**Service:** `src/services/cold-sms.ts` → `rawSendColdSms()`  
**Used by:** Cold SMS scheduler (sms_1 → sms_3)

```json
POST https://api.telnyx.com/v2/messages
{
  "to":                   "+1{lead_phone}",
  "from":                 "{COLD_SMS_TELNYX_FROM_NUMBER}",
  "text":                 "{template_resolved_cold_sms_body}",
  "messaging_profile_id": "{COLD_SMS_TELNYX_MESSAGING_PROFILE_ID}"
}
```

**Env vars:**
- `COLD_SMS_TELNYX_FROM_NUMBER`
- `COLD_SMS_TELNYX_MESSAGING_PROFILE_ID`
- `TELNYX_API_KEY` (shared)

**Template variables resolved before send:** `{{first_name}}`, `{{contact_name}}`, `{{company_name}}`, `{{location}}` — substituted from the lead row, no AI call.  
**Own rate-limit queue:** Isolated 2/min window.

---

### 5. Appointment Reminder SMS

**Service:** `src/jobs/appointment-sms-reminder-scheduler.ts`  
**Used by:** Pre-appointment reminder cron (fires before scheduled meeting)

The from number is selected dynamically based on **which campaign booked the appointment:**

| Lead source | From number env var | Profile env var |
|---|---|---|
| Closed-lost | `CLOSED_LOST_TELNYX_FROM_NUMBER` | `CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID` |
| Cold | `COLD_SMS_TELNYX_FROM_NUMBER` | `COLD_SMS_TELNYX_MESSAGING_PROFILE_ID` |
| MQL / no-show / default | `TELNYX_FROM_NUMBER` | `TELNYX_MESSAGING_PROFILE_ID` |

```json
POST https://api.telnyx.com/v2/messages
{
  "to":                   "+1{lead_phone}",
  "from":                 "{campaign_specific_from_number}",
  "text":                 "{reminder_message_body}",
  "messaging_profile_id": "{campaign_specific_profile_id}"
}
```

---

---

## INSTANTLY — Lead Enrollment

**Endpoint (same for every campaign):**
```
POST https://api.instantly.ai/api/v2/leads
Authorization: Bearer {INSTANTLY_API_KEY}
```

**How it works:** Enrolling a lead creates them inside the Instantly campaign and starts the email sequence. All follow-up emails after the first are handled automatically by Instantly's internal scheduler — we only make one API call per lead per campaign.

---

### 1. MQL Campaign Email

**Service:** `src/services/emails.ts` → `addLeadToCampaign()`  
**Used by:** MQL outreach scheduler (email steps 1, 8, 15 — every 7th step in the 21-step cadence)

**Pre-check:** Email deliverability verified via `verify.example.com` before enrolling. If undeliverable, lead is marked `Email Invalid - Sequence Not Started` and skipped.

```json
POST https://api.instantly.ai/api/v2/leads
{
  "email":                 "lead@example.com",
  "first_name":            "{LEAD_FIRST_NAME}",
  "last_name":             "{LEAD_LAST_NAME}",
  "company_name":          "{BUSINESS_NAME} {CUSTOMER_TYPE}",
  "campaign":              "{campaign_id_from_mql_email_sequences_table}",
  "skip_if_in_workspace":  false,
  "skip_if_in_campaign":   true,
  "skip_if_in_list":       true,
  "custom_variables": {
    "email1subject": "{ai_generated_subject}",
    "email1body":    "{ai_generated_body}",
    "email2subject": "{ai_generated_subject}",
    "email2body":    "{ai_generated_body}",
    "email3subject": "{ai_generated_subject}",
    "email3body":    "{ai_generated_body}",
    "email4subject": "{ai_generated_subject}",  // optional — only if sequence has 4 emails
    "email4body":    "{ai_generated_body}"       // optional
  }
}
```

**Campaign ID source:** Looked up from the `mql_email_sequences` table by `sequence_key` — configurable per lead type without a code deploy.

---

### 2. No-Show Campaign Email

**Service:** `src/services/noshow-emails.ts` → `enrollNoshowInInstantly()`  
**Triggered by:** `src/services/noshow-followup.ts` — fires after the **5th (last) SMS attempt**, only if the lead has not already replied via SMS (`sms_replied_to_or_not = false`)

```json
POST https://api.instantly.ai/api/v2/leads
{
  "email":                 "lead@example.com",
  "first_name":            "{LEAD_FIRST_NAME}",
  "last_name":             "{LEAD_LAST_NAME}",
  "company_name":          "{BUSINESS_NAME} {CUSTOMER_TYPE}",
  "campaign":              "{NOSHOW_INSTANTLY_CAMPAIGN_ID}",
  "skip_if_in_workspace":  false,
  "skip_if_in_campaign":   true,
  "skip_if_in_list":       true,
  "custom_variables": {
    "email1subject": "{ai_generated_subject}",
    "email1body":    "{ai_generated_body}",
    "email2subject": "{ai_generated_subject}",
    "email2body":    "{ai_generated_body}",
    "email3subject": "{ai_generated_subject}",
    "email3body":    "{ai_generated_body}"
  }
}
```

**Env var:** `NOSHOW_INSTANTLY_CAMPAIGN_ID`  
**AI generation:** All 6 custom variable values are AI-generated by `generateNoshowSequences()` before enrollment. They are pre-stored in `no_show_followups` and reused (idempotent).

---

### 3. Closed-Lost Campaign Email

**Service:** `src/services/closed-lost-emails.ts` → `enrollInInstantly()` (called via `enrollClosedLostInInstantly()`)  
**Used by:** Closed-lost scheduler — **only on the `email_1` step**. Steps `email_2`, `email_3`, `email_4` are marked `handled_by_instantly` in logs (Instantly sends them automatically).

```json
POST https://api.instantly.ai/api/v2/leads
{
  "email":                 "lead@example.com",
  "first_name":            "{LEAD_FIRST_NAME}",
  "last_name":             "{LEAD_LAST_NAME}",
  "company_name":          "{BUSINESS_NAME} {CUSTOMER_TYPE}",
  "campaign":              "{CLOSED_LOST_INSTANTLY_CAMPAIGN_ID}",
  "skip_if_in_workspace":  false,
  "skip_if_in_campaign":   true,
  "skip_if_in_list":       true,
  "custom_variables": {
    "email_1_subject": "{ai_generated_subject}",
    "email_1_body":    "{ai_generated_body}",
    "email_2_body":    "{ai_generated_body}",
    "email_3_body":    "{ai_generated_body}",
    "email_4_body":    "{ai_generated_body}"
  }
}
```

**Env var:** `CLOSED_LOST_INSTANTLY_CAMPAIGN_ID`  
**Fallback hardcoded campaign ID:** `00000000-0000-0000-0000-000000000197` (used if env var is missing)  
**Note on custom_variable naming:** Closed-lost uses `email_1_subject` / `email_1_body` (underscores between number and word), whereas MQL/no-show use `email1subject` / `email1body` (no underscore). This matches the variable names configured inside each respective Instantly campaign.

---

### 4. Cold SMS → Email Fallback

**Service:** `src/services/cold-sms-instantly.ts` → `enrollColdLeadInInstantly()`  
**Triggered by:** Two separate points in the cold lead flow:
- After all 3 cold SMS messages sent and lead never replied
- After all 3 chatback follow-ups sent and lead still hasn't replied

```json
POST https://api.instantly.ai/api/v2/leads
{
  "email":                 "lead@example.com",
  "first_name":            "{LEAD_FIRST_NAME}",
  "last_name":             "{LEAD_LAST_NAME}",
  "company_name":          "{BUSINESS_NAME} {CUSTOMER_TYPE}",
  "campaign":              "00000000-0000-0000-0000-000000000189",
  "skip_if_in_workspace":  false,
  "skip_if_in_campaign":   true,
  "skip_if_in_list":       true,
  "custom_variables": {
    "company_name": "{BUSINESS_NAME} {CUSTOMER_TYPE}"
  }
}
```

**Campaign ID:** Hardcoded (`00000000-0000-0000-0000-000000000189`) — no env var override.  
**No AI generation:** The cold Instantly campaign has its own fixed email copy; only `company_name` is personalized.

---

### 5. MQL Info-Request Campaign Email

**Service:** `src/services/emails.ts` → `enrollLeadInInfoRequestCampaign()`  
**Used by:** MQL webhook handler when a lead replies asking for more information

```json
POST https://api.instantly.ai/api/v2/leads
{
  "campaign":                      "{campaignId_passed_as_param}",
  "email":                         "lead@example.com",
  "website":                       "https://example.com",
  "phone":                         "+15550100000",
  "lt_interest_status":            1,
  "pl_value_lead":                 "High",
  "skip_if_in_workspace":          false,
  "skip_if_in_campaign":           true,
  "skip_if_in_list":               true,
  "verify_leads_for_lead_finder":  false,
  "verify_leads_on_import":        false,
  "custom_variables": {
    "company_name": "{BUSINESS_NAME} {CUSTOMER_TYPE}"
  }
}
```

**Campaign ID:** Passed dynamically by the webhook handler based on which campaign the lead should enter.

---

## Summary Table

| Campaign | Channel | From / Campaign | Custom Vars | AI-generated? |
|---|---|---|---|---|
| MQL | SMS | `TELNYX_FROM_NUMBER` | n/a | Yes (sequence generator) |
| No-Show | SMS | `TELNYX_FROM_NUMBER` | n/a | Yes (noshow sequence generator) |
| Closed-Lost | SMS | `CLOSED_LOST_TELNYX_FROM_NUMBER` | n/a | Yes (CL sequence generator) |
| Cold | SMS | `COLD_SMS_TELNYX_FROM_NUMBER` | n/a | No (template substitution) |
| Appointment Reminder | SMS | Per-campaign from number | n/a | No (fixed message) |
| MQL | Email (Instantly) | `mql_email_sequences` table | email1–4 subject+body | Yes |
| No-Show | Email (Instantly) | `NOSHOW_INSTANTLY_CAMPAIGN_ID` | email1–3 subject+body | Yes |
| Closed-Lost | Email (Instantly) | `CLOSED_LOST_INSTANTLY_CAMPAIGN_ID` | email_1–4 subject+body | Yes |
| Cold | Email (Instantly) | `{COLD_INSTANTLY_CAMPAIGN_ID}` (hardcoded) | company_name only | No |
| MQL Info-Request | Email (Instantly) | dynamic param | company_name only | No |
