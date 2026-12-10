# Setup

You need Python 3.9 or newer. On Windows also run `python -m pip install tzdata`, and type `python` instead of
`python3`.

1. Download this folder and open a terminal inside it.
2. Run `python3 -m unittest discover -s tests`. The last line should say `OK`.
3. Run `python3 tools/run_demo.py`. Read the table and the list under it.
4. Open `config/business.json` and change the business name, assistant name, time zone, country code, call window,
   meeting length and your own meeting link.
5. Open `config/campaigns.json` and rewrite the messages in your own words. Every channel has a `first` and a
   `follow_up`. Keep `{last_touch}` in each follow up, so nobody hears the same words twice. Keep `automated assistant` in each call and
   `STOP` in each text and email. Keep only claims that are true for your business.
   Also rewrite each `reason`, which is what call screening hears. If your leads are people and not businesses, take
   `{company}` out of every message. Delete the campaigns you do not need.
6. Run `python3 tools/check_setup.py`. It should say `OK`.
7. Run the demo again.

## If something goes wrong

| You see | Do this |
| --- | --- |
| `NOT OK: ... no way to stop` | Put the STOP line back in that message |
| `NOT OK: Unknown time zone` | Use a name like `America/Toronto` or `Europe/London` |
| `Unknown time zone` on Windows | `python -m pip install tzdata` |
| `No run found` | Run `python3 tools/run_demo.py` first |
| `is not valid JSON` | Look for a missing comma on the line it names |
