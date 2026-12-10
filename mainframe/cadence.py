"""Which step comes next. The lead's status is checked every single time."""
from datetime import timedelta, timezone

MINIMUM_GAP = timedelta(hours=1)


def next_step(lead, steps, now, zone=timezone.utc):
    if lead.status != "active" or lead.step >= len(steps):
        return None
    step = steps[lead.step]
    if now < lead.enrolled_at + timedelta(days=step.day):
        return None
    if lead.last_contact_at and lead.step and _too_soon(lead, steps, now, zone):
        return None
    return step


def _planned_days(lead, steps):
    return steps[lead.step].day - steps[lead.step - 1].day


def _too_soon(lead, steps, now, zone):
    """Keep the planned spacing even when the engine starts late, so nobody gets a burst."""
    waited = now.astimezone(zone).date() - lead.last_contact_at.astimezone(zone).date()
    return waited.days < _planned_days(lead, steps) or now - lead.last_contact_at < MINIMUM_GAP


def due_at(lead, steps):
    """When the next step should have happened by. Used by the daily check."""
    due = lead.enrolled_at + timedelta(days=steps[lead.step].day)
    if lead.last_contact_at and lead.step:
        due = max(due, lead.last_contact_at + timedelta(days=_planned_days(lead, steps)))
    return due


def is_finished(lead, steps):
    return lead.status == "active" and lead.step >= len(steps)
