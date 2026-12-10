"""Save and reload everything that must survive a restart: leads, events, bookings and the do not contact list."""
import json
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .channels import MockWorld
from .models import Event, Lead

TIMES = ("enrolled_at", "resume_at", "last_contact_at")


def save(path, leads, events, world):
    state = {
        "leads": [asdict(lead) for lead in leads],
        "events": [asdict(event) for event in events],
        "records": world.records,
        "do_not_contact": sorted(world.suppressed),
        "email": {"sent": world.email_sent, "bounced": world.email_bounced,
                  "paused": world.email_paused},
    }
    Path(path).write_text(json.dumps(state, indent=1, default=str), encoding="utf-8")


def _lead(row):
    times = {name: datetime.fromisoformat(row[name]) for name in TIMES if row.get(name)}
    return Lead(**dict(row, **times))


def load(path):
    state = json.loads(Path(path).read_text(encoding="utf-8"))
    world = MockWorld(suppressed=state["do_not_contact"])
    world.records = state["records"]
    world.email_sent = state["email"]["sent"]
    world.email_bounced = state["email"]["bounced"]
    world.email_paused = state["email"]["paused"]
    leads = [_lead(row) for row in state["leads"]]
    events = [Event(**dict(row, at=datetime.fromisoformat(row["at"]))) for row in state["events"]]
    return leads, events, world
