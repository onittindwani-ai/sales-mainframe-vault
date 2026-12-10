# Pause / Resume Lead API

Two endpoints to pause or resume all outreach for a lead by phone number. Works across all channels (SMS, calls, Instantly emails) and all campaign types.

---

## Auth

All requests require this header:

```
x-api-key: pl_YOUR_SECRET
```

---

## POST /webhooks/pause-lead

Stops all outreach for the lead associated with the given phone number — Supabase scheduler, Instantly email sequences, and updates HubSpot status.

**URL:** `https://server.example.com/webhooks/pause-lead`

**Body:**
```json
{ "phone": "+15550100000" }
```

**cURL:**
```bash
curl -X POST https://server.example.com/webhooks/pause-lead \
  -H "Content-Type: application/json" \
  -H "x-api-key: pl_YOUR_SECRET" \
  -d '{"phone": "+15550100000"}'
```

---

## POST /webhooks/resume-lead

Resumes all outreach for the lead associated with the given phone number.

**URL:** `https://server.example.com/webhooks/resume-lead`

**Body:**
```json
{ "phone": "+15550100000" }
```

**cURL:**
```bash
curl -X POST https://server.example.com/webhooks/resume-lead \
  -H "Content-Type: application/json" \
  -H "x-api-key: pl_YOUR_SECRET" \
  -d '{"phone": "+15550100000"}'
```

---

## Notes

- The `phone` field accepts any format — `+1XXXXXXXXXX`, `1XXXXXXXXXX`, `XXXXXXXXXX`, etc. The system normalizes it internally.
- Returns `404` if no lead is found for that number.
- Returns `401` if the API key is missing or wrong.
