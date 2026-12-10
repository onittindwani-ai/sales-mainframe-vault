# Inbound playbook

## Who is in it
People who came to you: a form, a quote request, a callback request.

## When it starts
The moment the CRM marks them qualified. Call within minutes.

## How to frame it
They asked, so say what they asked for and offer a time. Do not pitch again from zero.

## The messages
The messages as shipped. The live ones are in `config/campaigns.json`, so edit them there. Words in braces are filled for each lead.

**Call, first time**

> Hi {first_name}, this is {assistant_name}, an automated assistant for {business_name}. You just asked us for a quote for {company}. Do you have 2 minutes so I can book a visit at a time that suits you?

**Call, every time after**

> Hi {first_name}, it is {assistant_name}, the automated assistant for {business_name}. I am following up on {last_touch} about the quote you asked for. Is now a good time for 2 minutes?

**Text, first time**

> Hi {first_name}, thanks for your request. {assistant_name}, an automated assistant for {business_name}, can book your visit. Which day works? Reply STOP to stop these messages.

**Text, every time after**

> Hi {first_name}, following {last_touch} about the quote you asked for. Which day suits you? {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

**Email, first time**

> Hi {first_name}, you asked {business_name} for a quote for {company}. Reply with a day that works. I am {assistant_name}, an automated assistant. Reply STOP to stop these messages.

**Email, every time after**

> Hi {first_name}, since {last_touch} I wanted to check in about the quote you asked for. Reply with a day that works, or say if the timing is wrong. {assistant_name}, automated assistant, {business_name}. Reply STOP to stop these messages.

`{last_touch}` becomes what happened last, for example "my call on March 3".

## What happens next

| Response | Next action |
| --- | --- |
| Books a time | Run the booking checklist, hand to sales, stop all messages. |
| Interested, no time yet | Keep the 21 step cadence. |
| Not a fit | Mark not fit. Never offer a time. |
| Asks to stop | Opt out on every channel. |
| No answer | Call again straight away, then follow the cadence. |

Any written reply that is not a stop request, a robot question or "not interested" goes to a person. A robot
question is answered, then a person takes over.

## Timing
Cadence `21-step` (21 steps): day 0 call, day 0 text, day 0 email, day 2 call, day 2 text, day 2 email, day 5 call, day 5 text, day 5 email, day 9 call, day 9 text, day 9 email, day 14 call, day 14 text, day 14 email, day 20 call, day 20 text, day 20 email, day 26 call, day 26 text, day 26 email.
