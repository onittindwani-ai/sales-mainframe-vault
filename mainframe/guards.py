"""The rules that stop an outreach system from embarrassing you. Each one is in docs/BREAK-LOG.md."""
import re
from zoneinfo import ZoneInfo

OPT_OUT = re.compile(
    r"^\s*(stop|stop ?all|unsubscribe|cancel|end|quit)\W*$|please stop|stop please|unsubscribe|remove me|"
    r"(stop|quit) (calling|ringing|texting|emailing|contacting|messaging)|take me off|leave me alone|"
    r"(do not|don'?t|never) (call|ring|text|contact|email|message)|opt ?out",
    re.IGNORECASE,
)
SCREENING = re.compile(
    r"reason for (your )?call|record your name|state your name|who(\'s| is) calling|screening",
    re.IGNORECASE,
)
AI_QUESTION = re.compile(
    r"\b(robot|bot|a\.?i|machine|computer|recording|automated)\b|real (person|human)|a human|"
    r"are you (a )?(real|human|person)",
    re.IGNORECASE,
)


class BlankVariableError(ValueError):
    pass


def _is_blank(value):
    return value is None or not str(value).strip()


def contact_keys(lead, country_code="1"):
    """The same person written 2 ways gives the same keys."""
    phone = (lead.phone or "").strip()
    if phone.startswith("+" + country_code):
        phone = phone[len(country_code) + 1:]
    digits = re.sub(r"\D", "", phone).lstrip("0")
    if country_code == "1" and len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    email = (lead.email or "").strip().lower()
    return frozenset(key for key in (digits, email) if key)


def in_call_window(moment, config):
    hour = moment.astimezone(ZoneInfo(config.timezone)).hour
    return config.window_start <= hour < config.window_end


def last_touch(lead, config):
    """'my call on March 3': what happened last, so a follow up never reads like a first message."""
    if not lead.last_channel or not lead.last_contact_at:
        return ""
    day = lead.last_contact_at.astimezone(ZoneInfo(config.timezone))
    return f"my {lead.last_channel} on {day:%B} {day.day}"


def template_values(lead, config):
    return {
        "last_touch": last_touch(lead, config),
        "first_name": lead.first_name,
        "company": lead.company,
        "business_name": config.business_name,
        "assistant_name": config.assistant_name,
    }


def render(template, values):
    """Fill a message, and refuse if any value is missing or empty."""
    names = re.findall(r"{(\w+)}", template)
    blank = sorted({name for name in names if _is_blank(values.get(name))})
    if blank:
        raise BlankVariableError("Empty variable: " + ", ".join(blank))
    return template.format(**values)


def is_opt_out(text):
    return bool(OPT_OUT.search(re.sub("[\u2018\u2019\u02bc]", "'", text or "")))


def is_screening(text):
    return bool(SCREENING.search(text or ""))


def screening_reply(config, reason):
    return (f"This is {config.assistant_name}, an automated assistant for "
            f"{config.business_name}, calling about {reason}.")


def ai_answer(question, config):
    """If someone asks whether this is a machine, the answer is always yes."""
    if not AI_QUESTION.search(question or ""):
        return None
    return (f"Yes, I am an automated assistant for {config.business_name}. "
            "I will ask a person from the team to follow up with you.")


def can_email(lead):
    """Addresses pulled from websites must be verified before the first email."""
    if _is_blank(lead.email) or lead.email_dead:
        return False
    return lead.email_source != "scraped" or lead.email_verified
