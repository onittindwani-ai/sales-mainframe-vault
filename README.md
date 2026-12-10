# Sales Mainframe Vault

**One system that knows what happened last, so a follow up never reads like a first message.**

The full code of a real outbound sales system, with every client detail replaced: the server that calls, texts, emails and
books, the dashboard, the call and message prompts, the automation workflows and the helper services. Plus a practice
version that runs offline on made up data, 5 campaign playbooks, a 21 step cadence, a booking checklist and a break log.

New here? Run the practice version first (below). Building the real thing? Start at `server/README.md`.

| Real system | What it is |
| --- | --- |
| `server/` | Calls, texts, emails, bookings, schedulers, with the database in `server/database/` |
| `dashboard/` | The web dashboard: pipeline, calls, messages, campaigns, analytics. Database files in `dashboard/database/` |
| `prompts/` | The full voice call prompts, text and email prompts and call scripts |
| `workflows/` | n8n workflows: no show follow up, closed lost, cold text, lead intake |
| `services/` | Rep routing, availability, CRM and vector search helpers, lead enrichment and research |
| `admin/`, `web-caller/`, `demo-call/` | Small control panel, browser test caller and a demo call page |
| `docs/system/` | How the system was designed, flow by flow |

**Database order:** `server/database/` first, then `dashboard/database/RUN-ORDER.md`.

Prompts and messages use `{PLACEHOLDERS}` for the business name, offer, customer type and prices. Fill them before use: the full list is in [PLACEHOLDERS.md](PLACEHOLDERS.md).

## Start here

Open this folder in Claude Code, Codex or another coding assistant and paste this:

```
Read README.md and 02-SETUP-PROMPT.md in this folder, then follow the rules and steps in 02-SETUP-PROMPT.md.
```

Or run it yourself (Python 3.9 or newer, nothing to install on Mac or Linux):

```
python3 -m unittest discover -s tests
python3 tools/run_demo.py
```

The demo moves made up leads through 5 weeks of all 5 campaigns and prints bookings, the safety rules that fired, and
what still needs a person.

## The practice version and the playbooks

| Path | What it is |
| --- | --- |
| `mainframe/` | The code: campaigns, cadence, booking, guards, daily check, and a fake phone, inbox, calendar and CRM |
| `config/` | Your business name, hours, time zone, messages and cadences |
| `playbooks/` | Cold outreach, inbound, reactivation, no shows, product education |
| `docs/21-STEP-CADENCE.md` | 7 calls, 7 texts, 7 emails over 4 weeks |
| `docs/BOOKING-CHECKLIST.md` | Calendar booking, CRM meeting and 4 details, or nothing |
| `docs/BREAK-LOG.md` | 10 problems, each with cause, fix and a test |
| `tools/` | Demo, setup check, booking check, daily check |
| `templates/` | A skill and 3 commands for Claude Code, and rules for Codex |
| `00-SETUP.md` to `04-GO-LIVE-PROMPTS.md` | Setup, checklist and prompts |

## Honest limits

* Cleaned from a real project. It has **not** been run against live providers since cleaning, and the web apps have not
  been built since cleaning. Expect to fix things. Read `server/KNOWN-ISSUES.md` first.
* The original database no longer exists. The database files were rebuilt from how the code uses it.
* You bring your own accounts and keys. Nothing here works until you do.
* `server/` does call, text and email real people once configured. The practice version never does.
* No promise of bookings or revenue.
* Calling, texting and email laws differ by place. Check yours before you contact anyone. Not legal advice.

More in [docs/HONEST-LIMITS.md](docs/HONEST-LIMITS.md) and [docs/HONESTY-AND-SAFETY.md](docs/HONESTY-AND-SAFETY.md).

Made by Onit Tindwani, Oryn AI. MIT licence.
