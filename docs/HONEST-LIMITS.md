# Honest limits

* This page is about the practice version (`mainframe/`). It was written for this kit and runs on made up data. The real
  system's code is in `server/`, with its own limits in `server/README.md` and `server/KNOWN-ISSUES.md`.
* It does not make calls, send texts or send email. You connect your own tools.
* It has no voice model, no web screen and no database. State is a JSON file.
* The day spacing of the 21 step cadence and the shorter cadences are starting plans, not measured best practice.
* The phrase matching for opt out, call screening and "are you a robot" is simple English. It will miss things. Review
  real conversations every day.
* Time zone handling covers 1 business time zone, not each lead's own.
* A follow up names the last kind of contact and its date. It does not summarise what was said.
* Any other reply goes to a person. The kit does not try to understand it.
* People are matched by phone digits (set `country_code`) and email address. A new number and a new address look like a new person.
* No weekend or holiday rules.
* It makes no promise about bookings, revenue or results.
