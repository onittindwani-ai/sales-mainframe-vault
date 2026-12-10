# No shows playbook

## Who is in it
People who booked a meeting and did not turn up.

## When it starts
After 7 quiet days, so your team can rebook by hand first. If they rebook, this never starts.

## How to frame it
No blame. Say you missed each other and ask for a new time.

## The messages
The messages as shipped. The live ones are in `config/campaigns.json`, so edit them there. Words in braces are filled for each lead.

**Call, first time**

> Hi {first_name}, this is {assistant_name}, an automated assistant for {business_name}. We had a visit booked with {company} and missed each other. No problem at all. Shall we find a new time?

**Call, every time after**

> Hi {first_name}, it is {assistant_name}, the automated assistant for {business_name}. I am following up on {last_touch} about finding a new time for the visit. Is now a good time for 2 minutes?

**Text, first time**

> Hi {first_name}, we missed each other for the visit to {company}. Want a new time? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Text, every time after**

> Hi {first_name}, following {last_touch} about finding a new time for the visit. Which day suits you? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, first time**

> Hi {first_name}, sorry we missed each other. Reply with a day that works and {business_name} will rebook the visit. {assistant_name}, automated assistant. Reply STOP to stop these messages.

**Email, every time after**

> Hi {first_name}, since {last_touch} I wanted to check in about finding a new time for the visit. Reply with a day that works, or say if the timing is wrong. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

`{last_touch}` becomes what happened last, for example "my call on March 3".

## What happens next

| Response | Next action |
| --- | --- |
| Books again | Run the booking checklist, hand to sales. |
| Wants to cancel | A person reads it and closes the lead. |
| Asks to stop | Opt out on every channel. |
| No answer | Stop after the short cadence. |

Any written reply that is not a stop request, a robot question or "not interested" goes to a person. A robot
question is answered, then a person takes over.

## Timing
Cadence `6-step` (6 steps): day 0 call, day 0 text, day 0 email, day 4 call, day 4 text, day 4 email.

This shorter cadence is a starting suggestion. Change it in `config/cadences.json` after you see your own results.
