"""The daily check on the last run.

Usage: python3 tools/daily_check.py [results/state.json]
Reads what the system did and lists what a person needs to look at.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mainframe import daily_check, store  # noqa: E402
from mainframe.config import ConfigError, load_config  # noqa: E402


def main(argv):
    path = Path(argv[0]) if argv else ROOT / "results" / "state.json"
    try:
        leads, events, world = store.load(path)
        config = load_config(ROOT / "config")
    except FileNotFoundError:
        print("No run found. First run: python3 tools/run_demo.py")
        return 2
    except (ConfigError, json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        print(f"Cannot read the state or the settings: {error}")
        return 2
    # A demo run is dated ahead, so never look at it from before its last event.
    now = max([datetime.now(timezone.utc)] + [event.at for event in events])
    found = daily_check.problems(leads, events, world.records, now, config)
    print(f"{len(leads)} leads, {len(events)} things happened, {len(world.records)} bookings checked.")
    if not found:
        print("Nothing needs a person.")
    for problem in found:
        print(f"  {problem}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
