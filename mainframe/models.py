"""The records the kit works with. They are frozen: every change returns a new copy."""
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

STOPPED = ("booked", "opted_out", "not_fit", "needs_human", "closed", "completed")


@dataclass(frozen=True)
class Lead:
    id: str
    first_name: str
    company: str
    phone: str
    email: str
    campaign: str
    enrolled_at: datetime
    status: str = "active"
    step: int = 0
    fit: bool = True
    email_source: str = "form"
    email_verified: bool = False
    resume_at: Optional[datetime] = None
    last_contact_at: Optional[datetime] = None
    email_dead: bool = False
    last_channel: str = ""


@dataclass(frozen=True)
class Event:
    at: datetime
    lead_id: str
    campaign: str
    kind: str
    detail: str = ""
