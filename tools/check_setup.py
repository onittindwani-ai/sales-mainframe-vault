"""Check your settings before you trust them.

Usage: python3 tools/check_setup.py
Loads config/, fills every message with a sample lead and checks each campaign has a playbook.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mainframe import guards  # noqa: E402
from mainframe.config import ConfigError, load_config  # noqa: E402

SAMPLE = {"first_name": "Sam", "company": "Example Dental", "last_touch": "my call on March 1"}


def main():
    try:
        config = load_config(ROOT / "config")
        values = dict(SAMPLE, business_name=config.business_name,
                      assistant_name=config.assistant_name)
        for campaign in config.campaigns.values():
            for channel, pair in campaign.templates.items():
                for text in pair.values():
                    guards.render(text, values)
                    if channel != "call" and "STOP" not in text:
                        raise ConfigError(f"{campaign.key}: the {channel} has no way to stop.")
                    if channel == "call" and "automated assistant" not in text:
                        raise ConfigError(f"{campaign.key}: every call must say it is automated.")
            playbook = ROOT / "playbooks" / f"{campaign.key.replace('_', '-')}.md"
            if not playbook.exists():
                raise ConfigError(f"{campaign.key}: missing {playbook.name}.")
    except (ConfigError, guards.BlankVariableError, KeyError, TypeError, ValueError) as error:
        print(f"NOT OK: {error}")
        return 1
    longest = max(len(steps) for steps in config.cadences.values())
    print(f"OK: {len(config.campaigns)} campaigns, up to {longest} steps in a cadence, calls allowed {config.window_start}:00 to {config.window_end}:00 "
          f"{config.timezone}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
