# Cold outreach playbook

## Who is in it
People who have never heard of you and are likely paying someone else for the same job.

## When it starts
You have a verified list and a reason that matters to them. Verify scraped addresses before any email.

## How to frame it
Lead with what they pay or lose today, then the 1 thing you do differently. Never pretend you have spoken before.

## The messages
The messages as shipped. The live ones are in `config/campaigns.json`, so edit them there. Words in braces are filled for each lead.

**Call, first time**

> Hi {first_name}, this is {assistant_name}, an automated assistant for {business_name}. Does {company} book its service visits through another company or platform? If so, would a direct plan be worth 15 minutes?

**Call, every time after**

> Hi {first_name}, it is {assistant_name}, the automated assistant for {business_name}. I am following up on {last_touch} about whether a direct service plan would help {company}. Is now a good time for 2 minutes?

**Text, first time**

> Hi {first_name}, {assistant_name}, an automated assistant for {business_name}. Is {company} still booking service through a middleman? Reply STOP to stop these messages.

**Text, every time after**

> Hi {first_name}, following {last_touch} about whether a direct service plan would help {company}. Which day suits you? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, first time**

> Hi {first_name}, I am {assistant_name}, an automated assistant for {business_name}. We help businesses like {company} book service directly. Worth a short call? Reply STOP to stop these messages.

**Email, every time after**

> Hi {first_name}, since {last_touch} I wanted to check in about whether a direct service plan would help {company}. Reply with a day that works, or say if the timing is wrong. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

`{last_touch}` becomes what happened last, for example "my call on March 3".

## What happens next

| Response | Next action |
| --- | --- |
| Books a time | Run the booking checklist, hand to sales, stop all messages. |
| Interested, no time yet | Keep the cadence, answer the question asked. |
| Not interested | Close the lead. No more messages. |
| Asks to stop | Opt out on every channel. |
| No answer | Call again straight away, then text, then email. |

Any written reply that is not a stop request, a robot question or "not interested" goes to a person. A robot
question is answered, then a person takes over.

## Timing
Cadence `9-step` (9 steps): day 0 call, day 0 text, day 0 email, day 3 call, day 3 text, day 3 email, day 7 call, day 7 text, day 7 email.

This shorter cadence is a starting suggestion. Change it in `config/cadences.json` after you see your own results.
