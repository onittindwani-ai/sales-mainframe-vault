# The 21 step cadence

21 planned attempts over 4 weeks: 7 calls, 7 texts and 7 emails. The cadence runs for inbound leads.

The rule that matters more than the spacing: **check the lead's status before every single step**. A lead who booked,
opted out or was marked not a fit gets nothing more.

| Step | Day | Channel |
| --- | --- | --- |
| 1 | 0 | call |
| 2 | 0 | text |
| 3 | 0 | email |
| 4 | 2 | call |
| 5 | 2 | text |
| 6 | 2 | email |
| 7 | 5 | call |
| 8 | 5 | text |
| 9 | 5 | email |
| 10 | 9 | call |
| 11 | 9 | text |
| 12 | 9 | email |
| 13 | 14 | call |
| 14 | 14 | text |
| 15 | 14 | email |
| 16 | 20 | call |
| 17 | 20 | text |
| 18 | 20 | email |
| 19 | 26 | call |
| 20 | 26 | text |
| 21 | 26 | email |

Day 0 is the day the lead is enrolled. A call with no answer is dialled again straight away, and that second dial is part
of the same step.

The day spacing here is a starting plan, not a measured best. Edit `config/cadences.json` and run
`python3 tools/check_setup.py`.

Calls and texts only go out inside your call window. Email is skipped for an address that was pulled from a website and
not verified, and for everyone when the bounce rate is too high.
