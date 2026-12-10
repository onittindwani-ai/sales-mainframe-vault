# Availability Service

Express API that reads open meeting slots from HubSpot meeting links and picks which link to use for a contact. The routing rules are in [ROUTING.md](ROUTING.md).

Endpoints: `GET /health`, `/availability`, `/availability/summary`, `/availability/readable`, the same three under `/v2/`, and under `/v1/` (all links merged, no contact lookup).

## Setup

Copy `routing.config.example.json` to `routing.config.json` and set each rep name and HubSpot owner ID. Without it the example values are used and every contact goes to round-robin.

## Environment variables

- `HUBSPOT_TOKEN`: HubSpot access token (required).
- `SLUG_ROUNDROBIN`: round-robin meeting link slug.
- `SLUG_REP_1`, `SLUG_REP_2`: personal slugs, in the order of the reps in the config.
- `DEFAULT_TIMEZONE` or `BUSINESS_TIMEZONE`: IANA time zone (default `UTC`).
- `PORT`: default `3000`.

## Run

```bash
npm install
node server.js
```
