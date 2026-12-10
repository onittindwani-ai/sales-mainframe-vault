# {BUSINESS_NAME} — HubSpot Meeting Routing: Full Technical Breakdown

This document explains **exactly** how the routing server talks to HubSpot, what data it pulls, how it resolves the contact owner, and how every routing decision is made.

---

## Overview: The 4-Step Pipeline

Every inbound booking request goes through exactly 4 steps before a meeting is created:

```
[1] Contact Lookup  →  [2] Owner Resolution  →  [3] Routing Decision  →  [4] Book Meeting
```

---

## Step 1 — Contact Lookup

**Goal:** Given the contact's email address, fetch their HubSpot record to find out who owns them and when they were last active.

### API Call

```
GET https://api.hubapi.com/contacts/v1/contact/email/{email}/profile
Authorization: Bearer {HUBSPOT_ACCESS_TOKEN}
```

**Example:**
```
GET https://api.hubapi.com/contacts/v1/contact/email/john@example.com/profile
```

### Expected Response (success — 200 OK)

```json
{
  "vid": 12345,
  "properties": {
    "hubspot_owner_id": {
      "value": "67890"
    },
    "notes_last_updated": {
      "value": "0000000"
    },
    "createdate": {
      "value": "0000000"
    }
  }
}
```

### Fields We Extract

| Field | HubSpot Property | What It Means |
|---|---|---|
| `ownerId` | `hubspot_owner_id.value` | Numeric ID of the HubSpot user who owns this contact |
| `lastActivityTs` | `notes_last_updated.value` | Unix timestamp of the contact's last activity (notes, emails, calls, meetings) |
| `createTs` | `createdate.value` | Unix timestamp of when the contact was created in HubSpot |
| `vid` | `vid` | HubSpot's internal contact ID (used for diagnostics) |

### Timestamp Normalization — Important Detail

HubSpot's v1 API returns dates in **inconsistent units**:
- `notes_last_updated` → **seconds** (10-digit number, e.g. `1710000000`)
- `createdate` → **milliseconds** (13-digit number, e.g. `1709500000000`)

The server normalizes both to **seconds** before any date math:

```
if value > 9,999,999,999  →  divide by 1000  (milliseconds → seconds)
else                       →  use as-is       (already seconds)
```

### Error Cases

| HTTP Status | What It Means | What the Server Does |
|---|---|---|
| `404` | Contact not found in HubSpot | Routes to round-robin |
| `401` | Bad/expired access token | Returns error with full details |
| `429` | Rate limited by HubSpot | Returns error with full details |
| `5xx` | HubSpot server error | Returns error with full details |

---

## Step 2 — Owner Resolution

**Goal:** The contact record only gives us a numeric `hubspot_owner_id`. We need the owner's **first name** to make the routing decision.

This step only runs if `hubspot_owner_id` was present on the contact. If there's no owner ID, we skip this call entirely and proceed with `ownerFirstName = null`.

### API Call

```
GET https://api.hubapi.com/crm/v3/owners/{ownerId}
Authorization: Bearer {HUBSPOT_ACCESS_TOKEN}
```

**Example:**
```
GET https://api.hubapi.com/crm/v3/owners/67890
```

### Expected Response (success — 200 OK)

```json
{
  "id": "67890",
  "userId": 11111,
  "firstName": "{REP_NAME_1}",
  "lastName": "{REP_LAST_NAME_1}",
  "email": "person@example.com"
}
```

### Fields We Extract

| Field | What It's Used For |
|---|---|
| `firstName` | **The key field** — used in routing logic to match "{REP_NAME_1}" or "{REP_NAME_2}" |
| `lastName` | Stored in diagnostics only |
| `email` | Stored in diagnostics only |
| `userId` | Stored in diagnostics only |

### Owner Name Matching

The routing logic uses a **case-insensitive contains** check — not a strict equality match. This tolerates any formatting quirks from HubSpot:

```
"{rep_name_1}"     → matches {REP_NAME_1}  ✓
"{REP_NAME_1}"     → matches {REP_NAME_1}  ✓
"{REP_NAME_1} X."  → matches {REP_NAME_1}  ✓
"{rep_name_2}"    → matches {REP_NAME_2} ✓
"{REP_NAME_2} X." → matches {REP_NAME_2} ✓
"{REP_NAME_3}"  → no match → round-robin
```

---

## Step 3 — Routing Decision

**Goal:** Based on the owner's name and the contact's timestamps, pick exactly one of the 3 meeting slugs.

No API calls happen here — this is pure logic running on the data collected in Steps 1 and 2.

### The Decision Tree

```
Is there an owner?
│
├─ NO  →  Round-robin
│
└─ YES
   │
   Is the owner {REP_NAME_1} or {REP_NAME_2}?
   │
   ├─ NO  →  Round-robin
   │
   └─ YES
      │
      Is there a Last Activity Date?
      │
      ├─ YES
      │   ├─ Activity ≤ 30 days ago  →  Personal link ({REP_NAME_1} or {REP_NAME_2})
      │   └─ Activity > 30 days ago  →  Round-robin
      │
      └─ NO (unknown activity)
          Is there a Contact Create Date?
          │
          ├─ YES
          │   ├─ Created ≤ 3 days ago  →  Personal link ({REP_NAME_1} or {REP_NAME_2})
          │   └─ Created > 3 days ago  →  Round-robin
          │
          └─ NO  →  Round-robin (safe fallback)
```

### Why Two Different Thresholds?

| Date Field | Threshold | Reasoning |
|---|---|---|
| Last Activity Date | 30 days | If the owner actively engaged with the contact within the last month, they should handle the meeting |
| Contact Create Date | 3 days | Used as a fallback when there's no activity — a brand-new contact (≤3 days old) likely hasn't had time to accumulate activity yet, so we give the owner the benefit of the doubt |

### Routing Outcomes

| Condition | Slug Used |
|---|---|
| No owner | `{BOOKING_SLUG_ROUND_ROBIN}` |
| Owner not {REP_NAME_1} or {REP_NAME_2} | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_1}, activity ≤ 30 days | `{BOOKING_SLUG_REP_1}` |
| {REP_NAME_1}, activity > 30 days | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_1}, no activity, created ≤ 3 days | `{BOOKING_SLUG_REP_1}` |
| {REP_NAME_1}, no activity, created > 3 days | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_1}, no dates at all | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_2}, activity ≤ 30 days | `{BOOKING_SLUG_REP_2}` |
| {REP_NAME_2}, activity > 30 days | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_2}, no activity, created ≤ 3 days | `{BOOKING_SLUG_REP_2}` |
| {REP_NAME_2}, no activity, created > 3 days | `{BOOKING_SLUG_ROUND_ROBIN}` |
| {REP_NAME_2}, no dates at all | `{BOOKING_SLUG_ROUND_ROBIN}` |

---

## Step 4 — Book the Meeting

**Goal:** Send the actual meeting booking request to HubSpot using the slug resolved in Step 3.

### API Call

```
POST https://api.hubapi.com/scheduler/v3/meetings/meeting-links/book
Authorization: Bearer {HUBSPOT_ACCESS_TOKEN}
Content-Type: application/json
```

### Request Body

```json
{
  "slug": "{BOOKING_SLUG_REP_1}",
  "email": "john@example.com",
  "firstName": "John",
  "lastName": "Doe",
  "timezone": "{BUSINESS_TIMEZONE}",
  "startTime": 1712000000000,
  "duration": 30,
  "formFields": [],
  "guestEmails": []
}
```

> `startTime` must be in **milliseconds** (13-digit Unix timestamp).

### Expected Response (success)

HubSpot returns the full meeting booking confirmation object, which is passed back directly to the caller (n8n).

---

## Full Diagnostics Object

Every response — success or failure — includes a `diagnostics` block with the complete trace:

```json
{
  "diagnostics": {
    "contact": {
      "email": "john@example.com",
      "found": true,
      "vid": 12345,
      "ownerId": "0000000",
      "lastActivityTs": 1710000000,
      "createTs": 1709500000,
      "lookupError": null
    },
    "owner": {
      "ownerId": "0000000",
      "firstName": "{REP_NAME_1}",
      "lastName": "{REP_LAST_NAME_1}",
      "email": "person@example.com",
      "userId": 11111,
      "lookupError": null
    },
    "routing": {
      "slug": "{BOOKING_SLUG_REP_1}",
      "reason": "Owner is {REP_NAME_1}, last activity 5.2 days ago (≤30 days) → personal link"
    },
    "booking": {
      "success": true,
      "requestBody": { "...exact body sent to HubSpot..." },
      "httpStatus": 200,
      "response": { "...raw HubSpot response..." }
    }
  }
}
```

The `reason` field in `diagnostics.routing` is a human-readable string that explains exactly which branch of the decision tree fired — useful for debugging any unexpected routing outcome.

---

## HubSpot API Summary

| Step | Method | Endpoint | Auth |
|---|---|---|---|
| Contact lookup | `GET` | `/contacts/v1/contact/email/{email}/profile` | Bearer token |
| Owner resolution | `GET` | `/crm/v3/owners/{ownerId}` | Bearer token |
| Book meeting | `POST` | `/scheduler/v3/meetings/meeting-links/book` | Bearer token |

The access token is configured via the `HUBSPOT_ACCESS_TOKEN` environment variable on Vercel — it is never hardcoded.

---

## Configuration

The reps, owner IDs and meeting slugs are not hardcoded. Fill them in from the examples:

- `services/availability/routing.config.example.json`: copy to `routing.config.json` and set each rep name and HubSpot owner ID. Meeting slugs come from the env vars `SLUG_ROUNDROBIN`, `SLUG_REP_1`, `SLUG_REP_2`. Token env var: `HUBSPOT_TOKEN`.
- `services/crm-routing/routing.config.example.json`: copy to `routing.config.json` and set the round-robin slug and each rep name and slug. Token env var: `HUBSPOT_ACCESS_TOKEN`.

---

## Meeting Links Reference

```text
{BUSINESS_NAME} — HUBSPOT MEETING LINKS
=====================================
These are the actual HubSpot meeting slugs used by the routing server.
Booking URL format: https://meetings.hubspot.com/{slug}

────────────────────────────────────────────────────────────────────────────────
1. ROUND-ROBIN (default / fallback)
────────────────────────────────────────────────────────────────────────────────
Slug:   {BOOKING_SLUG_ROUND_ROBIN}
URL:    https://meetings.hubspot.com/{BOOKING_SLUG_ROUND_ROBIN}

Used when:
  • Contact has no owner
  • Owner is not {REP_NAME_1} or {REP_NAME_2}
  • Owner is {REP_NAME_1} or {REP_NAME_2} BUT last activity was > 30 days ago
  • Owner is {REP_NAME_1} or {REP_NAME_2}, no activity date, and contact was created > 3 days ago
  • No date information available at all

────────────────────────────────────────────────────────────────────────────────
2. {REP_NAME_1} — Personal Meeting Link
────────────────────────────────────────────────────────────────────────────────
Slug:   {BOOKING_SLUG_REP_1}
URL:    https://meetings.hubspot.com/{BOOKING_SLUG_REP_1}

Used when:
  • Contact owner is {REP_NAME_1} AND last activity was ≤ 30 days ago
  • Contact owner is {REP_NAME_1} AND no activity date, but contact created ≤ 3 days ago

────────────────────────────────────────────────────────────────────────────────
3. {REP_NAME_2} — Personal Meeting Link
────────────────────────────────────────────────────────────────────────────────
Slug:   {BOOKING_SLUG_REP_2}
URL:    https://meetings.hubspot.com/{BOOKING_SLUG_REP_2}

Used when:
  • Contact owner is {REP_NAME_2} AND last activity was ≤ 30 days ago
  • Contact owner is {REP_NAME_2} AND no activity date, but contact created ≤ 3 days ago

────────────────────────────────────────────────────────────────────────────────
ROUTING LOGIC SUMMARY
────────────────────────────────────────────────────────────────────────────────

  No owner?                          → Round-robin
  Owner not {REP_NAME_1} or {REP_NAME_2}?         → Round-robin
  Owner is {REP_NAME_1} or {REP_NAME_2}?
    Last activity ≤ 30 days ago      → Personal link
    Last activity > 30 days ago      → Round-robin
    No activity date, created ≤ 3d   → Personal link
    No activity date, created > 3d   → Round-robin
    No dates at all                  → Round-robin (safe fallback)
```
