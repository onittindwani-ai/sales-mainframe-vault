# Product education playbook

## Who is in it
People who signed up on their own and have not used what they bought.

## When it starts
A day after sign up if the first step is not done.

## How to frame it
Help, do not sell. Name the 1 next step.

## The messages
The messages as shipped. The live ones are in `config/campaigns.json`, so edit them there. Words in braces are filled for each lead.

**Call, first time**

> Hi {first_name}, this is {assistant_name}, an automated assistant for {business_name}. You signed up for the {business_name} plan for {company}. Is there anything stopping you from booking your first visit?

**Call, every time after**

> Hi {first_name}, it is {assistant_name}, the automated assistant for {business_name}. I am following up on {last_touch} about booking your first visit. Is now a good time for 2 minutes?

**Text, first time**

> Hi {first_name}, {assistant_name} here, an automated assistant for {business_name}. Need a hand booking the first visit for {company}? Reply STOP to stop these messages.

**Text, every time after**

> Hi {first_name}, following {last_touch} about booking your first visit. Which day suits you? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, first time**

> Hi {first_name}, welcome to {business_name}. The first step for {company} is booking your first visit. Reply with a day. {assistant_name}, automated assistant. Reply STOP to stop these messages.

**Email, every time after**

> Hi {first_name}, since {last_touch} I wanted to check in about booking your first visit. Reply with a day that works, or say if the timing is wrong. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

`{last_touch}` becomes what happened last, for example "my call on March 3".

## What happens next

| Response | Next action |
| --- | --- |
| Wants help booking | Book a short session. |
| Has a problem | Hand to a person. |
| Asks to stop | Opt out on every channel. |
| No answer | Stop after 3 steps. |

Any written reply that is not a stop request, a robot question or "not interested" goes to a person. A robot
question is answered, then a person takes over.

## Timing
Cadence `education-3-step` (3 steps): day 0 email, day 3 text, day 7 call.

This shorter cadence is a starting suggestion. Change it in `config/cadences.json` after you see your own results.
