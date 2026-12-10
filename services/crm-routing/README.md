# CRM Routing

Looks up a contact in HubSpot, resolves the contact owner, picks a meeting slug and books the meeting. `src/booking.js` exports `orchestrateBooking(payload)`, which returns the result with a full `diagnostics` block. The rules are explained in [../availability/ROUTING.md](../availability/ROUTING.md).

## Setup

Copy `routing.config.example.json` to `routing.config.json` and set the round-robin slug and each rep name and slug.

## Environment variables

- `HUBSPOT_ACCESS_TOKEN`: HubSpot access token (required).

## Run

```bash
npm install
```

`package.json` points its `start` and `dev` scripts at `server.js`, which is not part of this folder. Call `orchestrateBooking` from your own HTTP server.
