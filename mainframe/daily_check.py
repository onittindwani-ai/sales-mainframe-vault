"""The daily check. A broken automation does not announce itself."""
from collections import Counter

from . import cadence
from .booking import missing_steps

MINIMUM_EMAILS = 20
STALLED_DAYS = 7
OVERDUE_DAYS = 2


def should_pause_email(sent, bounced, limit, minimum=MINIMUM_EMAILS):
    return sent >= minimum and bounced / sent > limit


def find_disagreements(calendar_busy, other_busy):
    """Times that one system says are taken and the other says are free."""
    return sorted(set(calendar_busy) ^ set(other_busy))


def totals(events):
    """Attempts, connects, bookings and show ups for every campaign."""
    names = {"attempt": "attempts", "connected": "connects",
             "booked": "bookings", "showed_up": "show_ups"}
    table = {}
    for event in events:
        if event.kind in names:
            table.setdefault(event.campaign, Counter())[names[event.kind]] += 1
    return table


def _overdue(lead, config, now):
    if lead.status == "no_show_wait":
        return (now - lead.resume_at).days >= OVERDUE_DAYS
    campaign = config.campaigns.get(lead.campaign)
    if lead.status != "active" or campaign is None:
        return False
    steps = config.cadences[campaign.cadence]
    return lead.step < len(steps) and (now - cadence.due_at(lead, steps)).days >= OVERDUE_DAYS


def problems(leads, events, records, now, config=None):
    found = []
    for lead_id, record in records.items():
        gaps = missing_steps(record)
        if gaps:
            found.append(f"{lead_id}: booking is missing {', '.join(gaps)}")
    last_seen = {event.lead_id: event.at for event in events if event.kind == "attempt"}
    reasons = {event.lead_id: f" ({event.kind.replace('_', ' ')}: {event.detail})"
               for event in events if event.detail and event.kind != "attempt"}
    for lead in leads:
        if lead.status == "needs_human":
            found.append(f"{lead.id}: waiting for a person{reasons.get(lead.id, '')}")
        last = last_seen.get(lead.id, lead.enrolled_at)
        if config and _overdue(lead, config, now):
            found.append(f"{lead.id}: a step is overdue, check the engine is running")
        elif lead.status == "active" and (now - last).days > STALLED_DAYS:
            found.append(f"{lead.id}: no attempt for more than {STALLED_DAYS} days")
    return found


def run(leads, events, records, world, config, now):
    """Report, and fix only what is safe to fix without a person."""
    fixed = []
    if not world.email_paused and should_pause_email(
            world.email_sent, world.email_bounced, config.email_bounce_limit):
        world.email_paused = True
        fixed.append("email paused: too many bounces")
    return {"totals": totals(events), "problems": problems(leads, events, records, now, config),
            "fixed": fixed}
