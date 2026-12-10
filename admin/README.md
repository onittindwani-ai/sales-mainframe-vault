# Admin Panel

Next.js dashboard for the outreach system, served under `/admin`: analytics, leads, conversations, SMS and email sequences, campaign config, cadence, prompt templates, logs and a browser test call. It reads and writes through the backend API.

## Environment variables

- `ADMIN_PASSWORD`: login password (required).
- `NEXT_PUBLIC_API_URL`: backend base URL (default `http://localhost:3001`).
- `NEXT_PUBLIC_BUSINESS_NAME`: name shown in the panel.
- `NEXT_PUBLIC_AGENT_NAME`: name shown for the AI agent.

## Run

```bash
npm install
npm run dev
npm run build && npm start
```
