# Workflow 07 — Inbound Email Reply Handler (Instantly → Server)

## What It Does
Receives email reply webhooks from Instantly when a lead replies to an outreach email. Generates an AI reply, sends it back via Instantly, saves the conversation, and logs to HubSpot.

## Where the Code Lives
`src/api/webhooks/instantly.ts`

## Trigger
- **Who fires it:** Instantly, when a lead replies to a campaign email
- **Method:** HTTP POST to `https://server.example.com/webhooks/instantly`

## Webhook Body Shape
```json
{
  "lead_email": "person@example.com",
  "reply_text": "Hey, tell me more...",
  "campaign_id": "instantly-campaign-uuid"
}
```
Also accepts `email` instead of `lead_email`, and `message` or `body` instead of `reply_text`.

## Step-by-Step Execution

### Step 0 — Respond 200 Immediately
Returns `{ received: true }`.

### Step 1 — Extract Fields
- `leadEmail` = `req.body.lead_email` or `req.body.email`
- `replyText` = `req.body.reply_text` or `req.body.message` or `req.body.body`
- `campaignId` = `req.body.campaign_id`
- **Branch — No leadEmail:** returns immediately, nothing processed.

### Step 2 — Look Up Lead by Email
Queries `leads` table `WHERE email = leadEmail`.
**Branch — No lead found:** logs warning, returns.

### Step 3 — Generate AI Reply
Calls `handleEmailReply(lead, replyText, replyText)` (see Workflow 08).
Returns a professional email reply string.

### Step 4 — Send Reply via Instantly
**Branch — apiKey AND campaignId both present:**
`POST https://api.instantly.ai/api/v2/emails/reply`
Body: `{ lead_email, campaign_id, reply_text: aiReply }`
If Instantly call fails → logs error, continues (does not block DB writes).

**Branch — Missing apiKey or campaignId:**
Logs warning, skips sending. DB writes still happen.

### Step 5 — Update Lead Record
Calls `updateLeadAfterEmailReply(leadId, replyText)`.
**DB update on `leads` table:**
| Column | Value |
|--------|-------|
| `last_email_reply` | replyText (inbound) |
| `last_reply_at` | NOW() |
| `email_replies_count` | incremented by 1 |

### Step 6 — Append to Conversations Thread (fire-and-forget)
Calls RPC `mql_append_email_message(p_lead_id, p_message_text=replyText, p_direction='received')`
Appends inbound email to the lead's email conversation thread in `conversations` table.

### Step 7 — Log to HubSpot (if hubspot_contact_vid exists)
Calls `logSmsActivity(hubspotVid, { body: '[Email reply]: ' + replyText, direction: 'INBOUND' })`

## Database Columns Written

### `leads` table
| Column | Value |
|--------|-------|
| `last_email_reply` | Inbound reply text |
| `last_reply_at` | NOW() |
| `email_replies_count` | count + 1 |

### `conversations` table (via RPC `mql_append_email_message`)
Appends the inbound email message with direction='received'.
