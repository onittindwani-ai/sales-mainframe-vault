"""Moves every lead forward by at most 1 step each time it runs."""
from dataclasses import replace
from datetime import timedelta
from zoneinfo import ZoneInfo

from . import booking, cadence, daily_check, guards
from .models import Event

CONNECTED = ("interested", "asks_if_ai", "not_interested", "opt_out", "reply")
KNOWN = CONNECTED + ("no_answer", "no_reply", "voicemail", "screening", "bounce", "unqualified")
# When 2 records are the same person, the one that matters most is kept.
KEEP_ORDER = ("opted_out", "booked", "no_show_wait", "needs_human", "closed", "not_fit", "completed", "active")


def enrol(leads, country_code="1"):
    """Nobody is treated as new twice, and an opt out wins over a fresh copy."""
    seen, kept, skipped = set(), [], []
    for lead in sorted(leads, key=lambda item: KEEP_ORDER.index(item.status)):
        keys = guards.contact_keys(lead, country_code)
        if keys & seen:
            skipped.append(lead)
        else:
            kept.append(lead)
            seen |= keys
    return kept, skipped


def receive(lead, text, now, config, world):
    """Pass in anything a lead writes at any time, so a late STOP is never missed."""
    return _handle(lead, "reply:" + text, now, config, world)


def mark_no_show(lead, now, quiet_days=7):
    """Stay silent while the team rebooks by hand, then start the no show campaign."""
    if lead.status != "booked":
        return lead
    return replace(lead, status="no_show_wait", resume_at=now + timedelta(days=quiet_days))


def mark_rebooked(lead):
    """The team found a new time, so the no show campaign never starts."""
    if lead.status == "opted_out":
        return lead
    return replace(lead, status="booked", resume_at=None)


def run_tick(leads, now, config, world):
    events, moved = [], []
    for lead in leads:
        try:
            lead, new_events = _advance(lead, now, config, world)
        except Exception as error:  # one broken lead or tool must never repeat contact to others
            new_events = [_event(lead, now, "send_failed", str(error))]
            lead = replace(lead, status="needs_human")
        moved.append(lead)
        events.extend(new_events)
    return moved, events


def _event(lead, now, kind, detail=""):
    return Event(now, lead.id, lead.campaign, kind, detail)


def _resume_no_show(lead, now):
    if lead.status != "no_show_wait" or now < lead.resume_at:
        return lead
    return replace(lead, campaign="no_show", status="active", step=0,
                   enrolled_at=now, resume_at=None, last_contact_at=None, last_channel="")


def _advance(lead, now, config, world):
    lead = _resume_no_show(lead, now)
    if lead.status != "active":
        return lead, []
    if guards.contact_keys(lead, config.country_code) & world.suppressed:
        stopped = replace(lead, status="opted_out")
        return stopped, [_event(lead, now, "opted_out", "asked to stop earlier")]
    if not lead.fit:
        return replace(lead, status="not_fit"), [_event(lead, now, "not_qualified")]
    campaign = config.campaigns.get(lead.campaign)
    if campaign is None:
        blocked = replace(lead, status="needs_human")
        return blocked, [_event(lead, now, "unknown_campaign", lead.campaign)]
    steps = config.cadences[campaign.cadence]
    step = cadence.next_step(lead, steps, now, ZoneInfo(config.timezone))
    if step is None:
        return lead, []
    if step.channel != "email" and not guards.in_call_window(now, config):
        return lead, []
    return _prepare(lead, step, steps, campaign, now, config, world)


def _prepare(lead, step, steps, campaign, now, config, world):
    if step.channel == "email" and (world.email_paused or not guards.can_email(lead)):
        return _next(lead, steps), [_event(lead, now, "email_skipped", "unverified, bounced or paused")]
    if step.channel != "email" and not any(ch.isdigit() for ch in lead.phone or ""):
        return _next(lead, steps), [_event(lead, now, "phone_skipped", "no phone number")]
    try:
        values = guards.template_values(lead, config)
        template = campaign.templates[step.channel]["follow_up" if values["last_touch"] else "first"]
        message = guards.render(template, values)
    except guards.BlankVariableError as error:
        blocked = replace(lead, status="needs_human")
        return blocked, [_event(lead, now, "blocked_blank_variable", str(error))]
    return _contact(lead, step, message, steps, now, config, world)


def _next(lead, steps):
    lead = replace(lead, step=lead.step + 1)
    if cadence.is_finished(lead, steps):
        return replace(lead, status="completed")
    return lead


def _contact(lead, step, message, steps, now, config, world):
    events = [_event(lead, now, "attempt", step.channel)]
    outcome = world.send(step.channel, lead.id, message)
    if step.channel == "call" and outcome == "no_answer":
        events.append(_event(lead, now, "double_dial"))
        outcome = world.send(step.channel, lead.id, message)
    lead, more = _handle(lead, outcome, now, config, world)
    events.extend(more)
    if outcome != "bounce":  # a bounced email never reached them, so it is not the last contact
        lead = replace(lead, last_contact_at=now, last_channel=step.channel)
    if lead.status == "active":
        lead = _next(lead, steps)
    return lead, events


def _heard(text, config):
    """What was said or typed. A stop beats everything, then the robot question."""
    if guards.is_opt_out(text):
        return "opt_out"
    if guards.ai_answer(text, config):
        return "asks_if_ai"
    return None


def _read(outcome, config):
    """Turn what a tool reports, or what someone said, into 1 word the engine knows."""
    if outcome.startswith("reply:"):
        text = outcome[len("reply:"):]
        fallback = "not_interested" if "not interested" in text.lower() else "reply"
        return _heard(text, config) or fallback
    if outcome.startswith("heard:"):
        text = outcome[len("heard:"):]
        return _heard(text, config) or ("screening" if guards.is_screening(text) else "reply")
    if outcome == "opted_out" or guards.is_opt_out(outcome):
        return "opt_out"
    return outcome


def _opt_out(lead, now, config, world):
    """The lead is stopped first, so a broken list can never lose the request."""
    stopped = replace(lead, status="opted_out")
    events = [_event(lead, now, "opted_out")]
    try:
        world.suppress(guards.contact_keys(lead, config.country_code))
    except Exception as error:
        events.append(_event(lead, now, "suppress_failed", str(error)))
    return stopped, events


def _handle(lead, raw, now, config, world):
    """Anything that ends outreach ends it everywhere. Anything unclear goes to a person."""
    outcome = _read(raw, config)
    booking_asked = outcome.startswith("book:")
    events = [_event(lead, now, "connected")] if outcome in CONNECTED or booking_asked else []
    if booking_asked:
        lead, more = _book(lead, outcome, now, config, world)
        return lead, events + more
    if outcome == "screening":
        reason = config.campaigns[lead.campaign].reason
        world.say(lead.id, guards.screening_reply(config, reason))
        events.append(_event(lead, now, "screening_handled"))
    elif outcome == "asks_if_ai":
        world.say(lead.id, guards.ai_answer("are you a robot", config))
        lead = replace(lead, status="needs_human")
        events.append(_event(lead, now, "said_automated_assistant", "asked if it is a robot"))
    elif outcome == "opt_out":
        lead, more = _opt_out(lead, now, config, world)
        events.extend(more)
    elif outcome == "not_interested":
        lead = replace(lead, status="closed")
    elif outcome == "unqualified":
        lead = replace(lead, status="not_fit")
        events.append(_event(lead, now, "not_qualified"))
    elif outcome == "bounce":
        lead, more = _bounce(lead, now, config, world)
        events.extend(more)
    elif outcome == "reply" or outcome not in KNOWN:
        lead = replace(lead, status="needs_human")
        events.append(_event(lead, now, "needs_person", raw))
    return lead, events


def _bounce(lead, now, config, world):
    events = [_event(lead, now, "email_bounced")]
    if not world.email_paused and daily_check.should_pause_email(
            world.email_sent, world.email_bounced, config.email_bounce_limit):
        world.email_paused = True
        events.append(_event(lead, now, "email_paused", "too many bounces"))
    return replace(lead, email_dead=True), events


def _slot(outcome, now, config):
    """'book:2:14' means 2 days from now at 14:00 in the business time zone."""
    _, days, hour = outcome.split(":")
    local_now = now.astimezone(ZoneInfo(config.timezone))
    local_slot = (local_now + timedelta(days=int(days))).replace(
        hour=int(hour), minute=0, second=0, microsecond=0)
    return local_slot.astimezone(now.tzinfo)


def _book(lead, outcome, now, config, world):
    slot = _slot(outcome, now, config)
    result = booking.book(lead, slot, slot, config, world, now)
    if not result.ok:
        failed = replace(lead, status="needs_human")
        return failed, [_event(lead, now, "booking_failed", ", ".join(result.errors))]
    return replace(lead, status="booked"), [
        _event(lead, now, "booked", result.record["details"]["appointment_time"]),
        _event(lead, now, "handed_to_sales"),
    ]
