# Reactivation playbook

## Who is in it
Old deals marked closed or lost, and quotes that went quiet.

## When it starts
On a date you choose, as long as they have not opted out.

## How to frame it
Mention that you spoke before and ask what changed. Do not repeat the first pitch word for word.

## The messages
The messages as shipped. The live ones are in `config/campaigns.json`, so edit them there. Words in braces are filled for each lead.

**Call, first time**

> Hi {first_name}, this is {assistant_name}, an automated assistant for {business_name}. We spoke about a plan for {company} a while back. Has anything changed since then?

**Call, every time after**

> Hi {first_name}, it is {assistant_name}, the automated assistant for {business_name}. I am following up on {last_touch} about the plan we quoted for {company}. Is now a good time for 2 minutes?

**Text, first time**

> Hi {first_name}, {assistant_name}, an automated assistant for {business_name}. Is a service plan for {company} back on your list? Reply STOP to stop these messages.

**Text, every time after**

> Hi {first_name}, following {last_touch} about the plan we quoted for {company}. Which day suits you? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, first time**

> Hi {first_name}, you looked at a plan for {company} before. If the timing is better now, reply and I will set up a short visit. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, every time after**

> Hi {first_name}, since {last_touch} I wanted to check in about the plan we quoted for {company}. Reply with a day that works, or say if the timing is wrong. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

`{last_touch}` becomes what happened last, for example "my call on March 3".

## What happens next

| Response | Next action |
| --- | --- |
| Books a time | Run the booking checklist, hand to sales. |
| Something changed | A person reads it and takes over. |
| Still no | Close the lead. |
| Asks to stop | Opt out on every channel. |
| No answer | Stop after the short cadence. Do not chase for months. |

Any written reply that is not a stop request, a robot question or "not interested" goes to a person. A robot
question is answered, then a person takes over.

## Timing
Cadence `6-step` (6 steps): day 0 call, day 0 text, day 0 email, day 4 call, day 4 text, day 4 email.

This shorter cadence is a starting suggestion. Change it in `config/cadences.json` after you see your own results.
