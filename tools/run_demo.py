"""Run 5 weeks of all 5 campaigns on made up leads, offline. Nothing is sent.

Usage: python3 tools/run_demo.py [--days 35] [--out results]
What it does: moves every sample lead through its campaign, books meetings,
handles no shows, runs the daily check and writes results/report.txt and state.json.
"""
import argparse
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mainframe import daily_check, engine, store  # noqa: E402
from mainframe.channels import MockWorld  # noqa: E402
from mainframe.config import ConfigError, load_config  # noqa: E402
from mainframe.models import Event, Lead  # noqa: E402

CHECK_HOUR = 20
CAUGHT = {"screening_handled": "call screening handled",
          "blocked_blank_variable": "call blocked for an empty variable",
          "said_automated_assistant": "said it is an automated assistant",
          "opted_out": "opted out, every channel stopped",
          "not_qualified": "not qualified, no time offered",
          "email_skipped": "email skipped (unverified or paused)",
          "double_dial": "double dials"}


def sample_leads(config, start):
    rows = json.loads((ROOT / "data" / "sample_leads.json").read_text(encoding="utf-8"))
    leads = [Lead(id=r["id"], first_name=r["first_name"], company=r["company"], phone=r["phone"],
                  email=r["email"], campaign=r["campaign"],
                  enrolled_at=start + timedelta(days=r["day"]), fit=r["fit"],
                  email_source=r["email_source"], email_verified=r["email_verified"])
             for r in rows]
    return [lead for lead in leads if lead.campaign in config.campaigns], {r["id"]: r for r in rows}


def meetings(leads, events, now, rows, config):
    """After a meeting time passes, mark it attended or missed."""
    seen = {(e.lead_id, e.detail) for e in events if e.kind in ("showed_up", "no_show")}
    booked = {e.lead_id: e.detail for e in events if e.kind == "booked"}
    new, moved = [], []
    for lead in leads:
        when = booked.get(lead.id)
        due = when and datetime.fromisoformat(when) <= now and (lead.id, when) not in seen
        if lead.status == "booked" and due:
            attended = rows[lead.id]["attends"]
            kind = "showed_up" if attended else "no_show"
            new.append(Event(now, lead.id, lead.campaign, kind, when))
            if not attended:
                lead = engine.mark_no_show(lead, now, config.no_show_quiet_days)
                rows[lead.id]["attends"] = True
        moved.append(lead)
    return moved, new


def simulate(days):
    config = load_config(ROOT / "config")
    zone = ZoneInfo(config.timezone)
    start = datetime(2027, 3, 1, 9, tzinfo=zone).astimezone(ZoneInfo("UTC"))
    leads, rows = sample_leads(config, start)
    leads, duplicates = engine.enrol(leads, config.country_code)
    skipped = len(rows) - len(leads) - len(duplicates)
    world = MockWorld({key: row["outcomes"] for key, row in rows.items()})
    events, fixed = [], []
    for hour in range(days * 24):
        now = start + timedelta(hours=hour)
        leads, new = engine.run_tick(leads, now, config, world)
        events += new
        leads, new = meetings(leads, events, now, rows, config)
        events += new
        if now.astimezone(zone).hour == CHECK_HOUR:
            report = daily_check.run(leads, events, world.records, world, config, now)
            fixed += report["fixed"]
    report = daily_check.run(leads, events, world.records, world, config, now)
    report["fixed"] = fixed
    report["skipped"] = skipped
    return config, leads, duplicates, events, world, report


def summary(config, duplicates, events, world, report, days):
    lines = [f"Sales Mainframe demo, {days} days, made up data, nothing was sent.", "",
             f"{'campaign':<20}{'attempts':>9}{'connects':>9}{'bookings':>9}{'show ups':>9}"]
    for key, campaign in config.campaigns.items():
        row = report["totals"].get(key, {})
        lines.append(f"{campaign.name:<20}" + "".join(
            f"{row.get(name, 0):>9}" for name in ("attempts", "connects", "bookings", "show_ups")))
    lines += ["", "Safety rules that fired:"]
    for kind, label in CAUGHT.items():
        count = sum(1 for e in events if e.kind == kind)
        lines.append(f"  {count:>3}  {label}")
    lines.append(f"  {len(duplicates):>3}  duplicate lead refused at enrolment")
    if report["skipped"]:
        lines.append(f"  {report['skipped']:>3}  sample leads left out: their campaign is not in your config")
    paused = ["email paused: too many bounces"] if world.email_paused else []
    report["fixed"] = report["fixed"] or paused
    lines += ["", "Daily check fixed: " + (", ".join(report["fixed"]) or "nothing")]
    lines += ["Daily check needs a person:"] + [f"  {p}" for p in report["problems"]]
    return "\n".join(lines) + "\n"


def save(folder, leads, events, world, text):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "report.txt").write_text(text, encoding="utf-8")
    store.save(folder / "state.json", leads, events, world)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, default=35)
    parser.add_argument("--out", type=Path, default=ROOT / "results")
    args = parser.parse_args()
    if args.days < 1:
        parser.error("--days must be 1 or more")
    try:
        config, leads, duplicates, events, world, report = simulate(args.days)
    except ConfigError as error:
        print(f"NOT OK: {error}")
        raise SystemExit(1)
    text = summary(config, duplicates, events, world, report, args.days)
    save(args.out, leads, events, world, text)
    print(text, end="")


if __name__ == "__main__":
    main()
