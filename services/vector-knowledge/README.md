# Vector Knowledge Middleware

Express API for an n8n RAG agent that works against Supabase and also proxies the outreach tools:

- `POST /api/execute`: AI corrected Supabase REST request.
- `POST /api/retellai-send-call-request`: start a Retell phone call.
- `POST /api/get-instantly-email-uuid`, `POST /api/instantly-reply-to-email`: Instantly email lookup and reply.
- `POST /api/cal-appointment-booking`: Cal.com booking.
- `GET /health`

## Environment variables

- `PORT`: default `3000`.
- `AI_WEBHOOK_URL`, `AI_WEBHOOK_AUTH_TOKEN`: the AI request crafting webhook.
- `BUSINESS_TIMEZONE`: attendee time zone for bookings (default `UTC`).
- `CAL_EVENT_TYPE_ID`: Cal.com event type ID.
- `REQUEST_TIMEOUT`: milliseconds, default `30000`.
- `NODE_ENV`, `VERCEL`: as usual for the host.

The Supabase key and project URL are set in `src/services/requestExecutor.js`, and the Retell and Cal.com keys in `src/server.js` (placeholders).

## Run

```bash
npm install
npm start
```
