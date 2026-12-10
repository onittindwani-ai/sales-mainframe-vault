# CRM Knowledge Middleware

Express API for an n8n RAG agent. `POST /api/execute` takes a request description (method, url, headers, params, body), has an AI webhook correct it, runs it against HubSpot and returns a structured result with status 200 even on errors. `GET /health` is the health check.

## Environment variables

- `PORT`: default `3000`.
- `AI_WEBHOOK_URL`, `AI_WEBHOOK_AUTH_TOKEN`: the AI request crafting webhook.
- `REQUEST_TIMEOUT`: milliseconds, default `30000`.
- `NODE_ENV`: `development` includes stack traces in errors.
- `VERCEL`: `1` skips the local listener.

The HubSpot token is set in `src/services/requestExecutor.js` (placeholder `YOUR_SECRET`).

## Run

```bash
npm install
npm start
```
