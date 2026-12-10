# Booking checklist

A meeting is booked only when every line below is true. If one fails, roll the booking back and hand the lead to a person.

## Before you write anything
- [ ] The lead is qualified. Never offer a time to the wrong person.
- [ ] The time the calendar saved is the time agreed on the call. Read it back.
- [ ] The time is in the future and inside your allowed hours, in your time zone.
- [ ] The slot is free in your 1 availability source.

## The booking itself
- [ ] 1. Calendar booking created.
- [ ] 2. Meeting record created in your CRM.
- [ ] 3. Appointment time saved on the lead, with the time zone.
- [ ] 4. Meeting link saved on the lead.
- [ ] 5. Status set to booked.
- [ ] 6. Contact email saved.

Lines 3 to 6 are the 4 details. Your reminder automations usually start from them, so a missing one means no reminder.

## After
- [ ] Exactly 1 system sends reminders.
- [ ] The AI stops contacting this person. Your team takes over.
- [ ] No confirmation call that turns into a second sales pitch.

Check a booking file with `python3 tools/check_booking.py <file.json>`. The code that does this is `mainframe/booking.py`.
