"""The booking checklist as a command.

Usage: python3 tools/check_booking.py data/example_booking_incomplete.json
Exits 0 when the booking is complete, 1 when something is missing, 2 when the file cannot be read.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mainframe.booking import missing_steps  # noqa: E402


def main(argv):
    if len(argv) != 1:
        print(__doc__)
        return 2
    try:
        record = json.loads(Path(argv[0]).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        print(f"Cannot read that booking file: {error}")
        return 2
    if not isinstance(record, dict):
        print("A booking file holds one JSON object.")
        return 2
    gaps = missing_steps(record)
    if not gaps:
        print("Complete: calendar booking, CRM meeting and all 4 details are there.")
        return 0
    print("NOT complete. Missing:")
    for gap in gaps:
        print(f"  {gap}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
