# Web Caller

Next.js page for testing the AI voice agent in the browser with a live transcript (Ultravox). It is served under `/caller` and posts the form to `/api/webrtc/start-call`, which your backend or reverse proxy must provide.

## Environment variables

- `NEXT_PUBLIC_BUSINESS_NAME`: name shown in the header and page title.
- `NEXT_PUBLIC_AGENT_NAME`: name shown for the AI agent.

## Run

```bash
npm install
npm run dev     # port 3003
npm run build && npm start     # port 3005
```
