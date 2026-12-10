"""A fake phone, inbox, calendar and CRM. It records what would happen and sends nothing.

To connect real tools, write a class with these same methods. See docs/CONNECT-YOUR-TOOLS.md.
"""
from datetime import timedelta

DEFAULT_OUTCOMES = {"call": "no_answer", "text": "no_reply", "email": "no_reply"}


class ChannelError(RuntimeError):
    pass


class MockWorld:
    def __init__(self, outcomes=None, fail_on=frozenset(), suppressed=(), shift_minutes=0):
        self.outcomes = {key: list(value) for key, value in (outcomes or {}).items()}
        self.fail_on = frozenset(fail_on)
        self.shift_minutes = shift_minutes
        self.booked_times = {}
        self.sent = []
        self.replies = []
        self.suppressed = set(suppressed)
        self.calendar = {}
        self.meetings = {}
        self.details = {}
        self.records = {}
        self.email_sent = 0
        self.email_bounced = 0
        self.email_paused = False

    def send(self, channel, lead_id, message):
        """Pretend to call, text or email, and say what happened."""
        self.sent.append({"channel": channel, "lead_id": lead_id, "message": message})
        queue = self.outcomes.get(lead_id)
        outcome = queue.pop(0) if queue else DEFAULT_OUTCOMES[channel]
        if channel == "email":
            self.email_sent += 1
            self.email_bounced += outcome == "bounce"
        return outcome

    def say(self, lead_id, message):
        """Answer inside the same conversation: who is calling, or yes, this is automated."""
        self.replies.append({"lead_id": lead_id, "message": message})

    def suppress(self, keys):
        """The do not contact list. Save it somewhere permanent in a live system."""
        self.suppressed |= set(keys)

    def is_busy(self, slot, minutes):
        return any(abs(slot - taken) < timedelta(minutes=minutes) for taken in self.calendar)

    def create_booking(self, slot, lead_id):
        self._maybe_fail("calendar_booking")
        saved = slot + timedelta(minutes=self.shift_minutes)
        self.calendar[slot] = f"booking-{lead_id}"
        self.booked_times[self.calendar[slot]] = saved
        return self.calendar[slot]

    def booking_time(self, booking_id):
        """The time the calendar really saved, read back so it can be checked."""
        return self.booked_times[booking_id]

    def cancel_booking(self, slot):
        self.calendar.pop(slot, None)

    def create_meeting(self, lead_id, booking_id):
        self._maybe_fail("crm_meeting")
        self.meetings[lead_id] = f"meeting-{booking_id}"
        return self.meetings[lead_id]

    def delete_meeting(self, lead_id):
        self.meetings.pop(lead_id, None)

    def save_record(self, lead_id, record):
        self.records[lead_id] = dict(record)

    def set_details(self, lead_id, details):
        self._maybe_fail("details")
        self.details[lead_id] = dict(details)

    def _maybe_fail(self, step):
        if step in self.fail_on:
            raise ChannelError(f"{step} failed")
