"""Loads config/*.json and refuses a setup that would break bookings."""
import json
from dataclasses import dataclass
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

CHANNELS = ("call", "text", "email")
SAMPLE_VALUES = {"first_name": "Sam", "company": "Example", "business_name": "Example",
                 "assistant_name": "Ava", "last_touch": "my call on March 1"}
TEXT_SETTINGS = ("business_name", "assistant_name", "meeting_link", "country_code")


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class Step:
    number: int
    day: int
    channel: str


@dataclass(frozen=True)
class Campaign:
    key: str
    name: str
    cadence: str
    reason: str
    templates: dict


@dataclass(frozen=True)
class Config:
    business_name: str
    assistant_name: str
    timezone: str
    window_start: int
    window_end: int
    availability_sources: tuple
    reminder_owners: tuple
    email_bounce_limit: float
    no_show_quiet_days: int
    meeting_link: str
    meeting_minutes: int
    country_code: str
    cadences: dict
    campaigns: dict

    def validate(self):
        if len(self.availability_sources) != 1:
            raise ConfigError("Use exactly 1 availability source. Two calendars will disagree.")
        if len(self.reminder_owners) != 1:
            raise ConfigError("Exactly 1 system sends reminders, or leads get them twice or never.")
        for name in TEXT_SETTINGS:
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ConfigError(f"{name} must be text in quotes, not empty.")
        self._validate_numbers()
        try:
            ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError, TypeError) as error:
            raise ConfigError(f"Unknown time zone: {self.timezone}") from error
        try:
            self.meeting_link.format(lead_id="L1")
        except (KeyError, IndexError, ValueError) as error:
            raise ConfigError("meeting_link may only contain {lead_id}.") from error
        for campaign in self.campaigns.values():
            self._validate_campaign(campaign)
        return self

    def _validate_numbers(self):
        whole = {"call_window start_hour": self.window_start, "call_window end_hour": self.window_end,
                 "meeting_minutes": self.meeting_minutes,
                 "no_show_quiet_days": self.no_show_quiet_days}
        for name, value in whole.items():
            if type(value) is not int or value < 0:
                raise ConfigError(f"{name} must be a whole number, without quotes.")
        if not self.window_start < self.window_end <= 24:
            raise ConfigError("The call window hours are wrong.")
        if type(self.email_bounce_limit) not in (int, float):
            raise ConfigError("email_bounce_limit must be a number, without quotes.")

    def _validate_campaign(self, campaign):
        steps = self.cadences.get(campaign.cadence)
        if not steps:
            raise ConfigError(f"{campaign.key}: cadence {campaign.cadence} does not exist.")
        days = [step.day for step in steps]
        if any(type(day) is not int or day < 0 for day in days) or days != sorted(days):
            raise ConfigError(f"{campaign.cadence}: days must be whole numbers in rising order.")
        for step in steps:
            if step.channel not in CHANNELS or step.channel not in campaign.templates:
                raise ConfigError(f"{campaign.key}: no message for channel {step.channel}.")
            self._validate_pair(campaign, step.channel)

    def _validate_pair(self, campaign, channel):
        pair = campaign.templates[channel]
        if not isinstance(pair, dict) or not {"first", "follow_up"} <= set(pair):
            raise ConfigError(f"{campaign.key}: {channel} needs a first and a follow_up message.")
        for key in ("first", "follow_up"):
            try:
                pair[key].format(**SAMPLE_VALUES)
            except (KeyError, IndexError, ValueError, AttributeError) as error:
                raise ConfigError(f"{campaign.key}: the {channel} {key} message has a broken or "
                                  f"unknown blank. Use only {', '.join(SAMPLE_VALUES)}.") from error
        if "{last_touch}" not in pair["follow_up"]:
            raise ConfigError(f"{campaign.key}: the {channel} follow_up must mention {{last_touch}}, "
                              "or the lead hears the same words again.")


def _read(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise ConfigError(f"Missing file: {path}") from error
    except json.JSONDecodeError as error:
        raise ConfigError(f"{path} is not valid JSON, line {error.lineno}.") from error


def _cadences(raw):
    return {
        name: tuple(Step(number, row["day"], row["channel"]) for number, row in enumerate(rows, 1))
        for name, rows in raw.items()
    }


def load_config(folder):
    folder = Path(folder)
    business = _read(folder / "business.json")
    campaigns = _read(folder / "campaigns.json")
    cadences = _read(folder / "cadences.json")
    try:
        config = _build(business, campaigns, cadences)
    except KeyError as error:
        raise ConfigError(f"A setting is missing: {error}") from error
    except (TypeError, AttributeError) as error:
        raise ConfigError(f"A setting has the wrong shape: {error}") from error
    return config.validate()


def _build(business, campaigns, cadences):
    return Config(
        business_name=business["business_name"],
        assistant_name=business["assistant_name"],
        timezone=business["timezone"],
        window_start=business["call_window"]["start_hour"],
        window_end=business["call_window"]["end_hour"],
        availability_sources=tuple(business["availability_sources"]),
        reminder_owners=tuple(business["reminder_owners"]),
        email_bounce_limit=business["email_bounce_limit"],
        no_show_quiet_days=business["no_show_quiet_days"],
        meeting_link=business["meeting_link"],
        meeting_minutes=business["meeting_minutes"],
        country_code=business["country_code"],
        cadences=_cadences(cadences),
        campaigns={key: Campaign(key=key, **value) for key, value in campaigns.items()},
    )
