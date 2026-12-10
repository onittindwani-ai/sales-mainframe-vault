# Workflow 08 — AI Reply Engine (SMS + Email Conversations)

## What It Does
Generates contextual AI replies for inbound SMS and email messages. Maintains full conversation history per lead per channel so the AI always has context of the prior exchange.

## Where the Code Lives
`src/services/conversations.ts`
`src/services/ai.ts` (getAiReply)
`src/db/conversations.ts` (getConversation / upsertConversation)

## Trigger
Called internally by:
- Telnyx webhook handler → `handleSmsReply(lead, inboundMessage)`
- Instantly webhook handler → `handleEmailReply(lead, replyText, emailThread)`

---

## SMS Reply Flow — handleSmsReply(lead, inboundMessage)

### Step 1 — Load Conversation History
Calls `getConversation(lead.id, 'sms')`.
Queries `conversations` table for existing SMS thread for this lead.
Returns array of `{ role, content, timestamp }` messages, or empty array if first reply.

### Step 2 — Append Inbound Message
Adds the new inbound message as `{ role: 'user', content: inboundMessage, timestamp: ISO }` to the history array.

### Step 3 — Build System Prompt
SMS system prompt includes:
- Identity: "You are {AGENT_NAME} from {BUSINESS_NAME}"
- Goal: "Book a 15-minute walkthrough call"
- Lead context: name + company name
- HubSpot context summary (if available on lead)
- Style: "friendly, brief (1-3 sentences), conversational SMS style"

### Step 4 — Call AI
Calls `getAiReply(messages, systemPrompt)` — sends full conversation history + system prompt to the AI server (`AI_SERVER_URL` env var, n8n.example.com).
Returns `{ reply: string }`.

### Step 5 — Save Updated Conversation
Appends AI reply as `{ role: 'assistant', content: reply, timestamp: ISO }`.
Calls `upsertConversation(lead.id, 'sms', finalMessages)`.
**DB write on `conversations` table:**
| Column | Value |
|--------|-------|
| `lead_id` | Lead UUID |
| `channel` | `'sms'` |
| `messages` | Full updated messages array (JSON) |
| `updated_at` | NOW() |

Returns the reply string.

---

## Email Reply Flow — handleEmailReply(lead, inboundMessage, emailThread)

### Same structure as SMS with two differences:

**System prompt:** More formal — "professional yet friendly email reply, 2-4 sentences, clear CTA to schedule a call."

**Context building:** If `emailThread !== inboundMessage`, wraps content as:
`"[Thread context]: {emailThread}\n\n[Latest reply]: {inboundMessage}"`
This gives the AI the full thread + isolates the latest reply.

**DB write:** Same as SMS but `channel = 'email'`.

---

## Database Columns Written

### `conversations` table
| Column | Value | Source |
|--------|-------|--------|
| `lead_id` | Lead UUID | From lead |
| `channel` | `'sms'` or `'email'` | Channel type |
| `messages` | Full JSON array of all messages | Built in memory |
| `updated_at` | NOW() | Timestamp |

Upsert logic: updates existing row if one exists for this `(lead_id, channel)` pair, inserts if not.

## Key Env Vars
| Var | Purpose |
|-----|---------|
| `AI_SERVER_URL` | n8n.example.com AI reply endpoint |
