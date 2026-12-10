"""Booking is the product. Every step happens, or nothing does."""
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from .guards import in_call_window

DETAILS = ("appointment_time", "meeting_link", "status", "contact_email")


@dataclass(frozen=True)
class BookingResult:
    ok: bool
    errors: tuple
    record: dict


def missing_steps(record):
    """The booking checklist: calendar booking, CRM meeting and the 4 details."""
    missing = [name for name in ("calendar_booking", "crm_meeting") if not record.get(name)]
    details = record.get("details") or {}
    missing += [name for name in DETAILS if not details.get(name)]
    invite, agreed = record.get("invite_time"), record.get("agreed_time")
    if invite and agreed and invite != agreed:
        missing.append("invite time does not match the time agreed on the call")
    return missing


def _refusals(lead, slot, agreed_slot, config, world, now):
    errors = []
    if not lead.fit:
        errors.append("lead is not qualified")
    if slot != agreed_slot:
        errors.append("invite time does not match the time agreed on the call")
    if slot <= now:
        errors.append("slot is in the past")
    if not in_call_window(slot, config):
        errors.append("slot is outside the allowed hours")
    if world.is_busy(slot, config.meeting_minutes):
        errors.append("slot is already taken")
    if not (lead.email or "").strip():
        errors.append("lead has no contact email")
    if not config.meeting_link.strip():
        errors.append("no meeting link is set")
    return tuple(errors)


def _details(lead, slot, config):
    local_time = slot.astimezone(ZoneInfo(config.timezone))
    return {
        "appointment_time": local_time.isoformat(),
        "meeting_link": config.meeting_link.format(lead_id=lead.id),
        "status": "booked",
        "contact_email": lead.email.strip(),
    }


def _undo(created_booking, created_meeting, lead, slot, world):
    """Undo each part on its own, so 1 failing undo never leaves the other behind."""
    problems = []
    steps = ((created_meeting, "meeting", lambda: world.delete_meeting(lead.id)),
             (created_booking, "calendar", lambda: world.cancel_booking(slot)))
    for created, name, undo in steps:
        if not created:
            continue
        try:
            undo()
        except Exception:
            problems.append(f"could not undo the {name}, check it by hand")
    return problems


def _record(booking_id, meeting_id, details, saved, agreed_slot, config):
    return {
        "calendar_booking": booking_id,
        "crm_meeting": meeting_id,
        "details": details,
        "reminder_owner": config.reminder_owners[0],
        "invite_time": saved.isoformat(),
        "agreed_time": agreed_slot.isoformat(),
    }


def book(lead, slot, agreed_slot, config, world, now):
    errors = _refusals(lead, slot, agreed_slot, config, world, now)
    if errors:
        return BookingResult(False, errors, {})
    created_booking = created_meeting = False
    try:
        details = _details(lead, slot, config)
        booking_id = world.create_booking(slot, lead.id)
        created_booking = True
        saved = world.booking_time(booking_id)
        if saved != agreed_slot:
            raise ValueError("the calendar saved a different time from the one agreed on the call")
        meeting_id = world.create_meeting(lead.id, booking_id)
        created_meeting = True
        world.set_details(lead.id, details)
        record = _record(booking_id, meeting_id, details, saved, agreed_slot, config)
        gaps = missing_steps(record)
        if gaps:
            raise ValueError("missing " + ", ".join(gaps))
        world.save_record(lead.id, record)
    except Exception as error:  # any failure from a connected tool
        problems = _undo(created_booking, created_meeting, lead, slot, world)
        return BookingResult(False, (f"{error}, booking rolled back", *problems), {})
    return BookingResult(True, (), record)
