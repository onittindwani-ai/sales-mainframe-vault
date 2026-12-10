# What broke, and how it was fixed

These are the problems we hit running outreach like this, written as problem, cause and fix. Each one is now a rule in
this kit with a test in `tests/test_vault.py`.

## 1. Pickups dropped because of call screening
**Problem.** Fewer people picked up.
**Cause.** The phone asked who was calling, and the AI treated that question like a person answering.
**Fix.** Recognise the screening prompt, answer with who you are and why, and do not count it as a connect.
**In the kit.** `guards.is_screening`, test `BreakLogCallScreening`.

## 2. Email got paused for bounces
**Problem.** The email sequence had to stop.
**Cause.** Many addresses were pulled from scraped websites.
**Fix.** Verify those before the first send, and pause email when the bounce rate climbs.
**In the kit.** `guards.can_email`, `daily_check.should_pause_email`, test `BreakLogEmailBounces`.

## 3. An empty variable made a call sound robotic
**Problem.** A call went out with a blank where a detail belonged.
**Cause.** A value was missing and nothing checked before dialling.
**Fix.** Refuse the call if any variable is blank, and flag the lead for a person.
**In the kit.** `guards.render`, test `BreakLogEmptyVariable`.

## 4. The AI said it was not an AI
**Problem.** A prospect got upset.
**Cause.** No rule told the agent how to answer that question.
**Fix.** If asked, it always says it is an automated assistant, then a person takes over. The call opener says it too.
**In the kit.** `guards.ai_answer`, test `BreakLogNotAnAI`.

## 5. Meetings were booked in the middle of the night
**Problem.** Bookings landed at hours nobody wanted.
**Cause.** A time zone mismatch.
**Fix.** A call window of 8 AM to 8 PM in the business time zone, for calls, texts and booking slots.
**In the kit.** `guards.in_call_window`, test `BreakLogNightMeetings`.

## 6. The confirmation call felt like a second sales pitch
**Problem.** Booked leads felt sold to twice.
**Cause.** A call before each meeting to confirm it.
**Fix.** Set the demo and do not touch it.
**In the kit.** Booked leads get no outreach, test `BreakLogSecondSalesPitch`.

## 7. Wrong times and the same lead called twice
**Problem.** The AI offered slots that were not free, and a lead got 2 calls.
**Cause.** Availability lived in 2 places, and they disagreed.
**Fix.** 1 source of availability, and 1 record per person.
**In the kit.** `Config.validate`, `engine.enrol`, test `BreakLogTwoCalendars`.

## 8. The invite did not match the call
**Problem.** A rep got several demos at the wrong time, and everything had to be paused.
**Cause.** The day and time in the invite did not match what was agreed on the call.
**Fix.** Read the saved time back from the calendar, compare it with the time agreed on the call, and undo the booking
if they differ. We paused, fixed the booking flow and restarted.
**In the kit.** `booking.book`, test `BreakLogWrongTimeInvite`.

## 9. Reminders went out twice
**Problem.** Leads got the same reminder by 2 routes.
**Cause.** The CRM and the booking tool both sent reminders.
**Fix.** Choose exactly 1 reminder sender.
**In the kit.** `Config.validate`, test `BreakLogDuplicateReminders`.

## 10. A skipped booking step broke reminders
**Problem.** Automated reminders did not fire.
**Cause.** A booking was saved without all its CRM details.
**Fix.** All steps or none, with a checker.
**In the kit.** `booking.missing_steps`, test `BreakLogSkippedSteps`.
