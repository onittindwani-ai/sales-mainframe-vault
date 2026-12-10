# Connect your own tools

Nothing in this kit calls, texts, emails or writes to a CRM. `mainframe/channels.py` holds a fake that records what
would happen. To go live, write a class with the same methods and pass it to the engine.

| Method | What your version must do |
| --- | --- |
| `send(channel, lead_id, message)` | Call, text or email, then return the outcome as a string |
| `say(lead_id, message)` | Answer inside the same conversation |
| `suppress(keys)`, `suppressed` | Your do not contact list, saved permanently and loaded at start |
| `email_sent`, `email_bounced`, `email_paused` | Counters the bounce rule reads and sets |
| `is_busy(slot, minutes)` | Ask your 1 availability source |
| `create_booking(slot, lead_id)`, `cancel_booking(slot)` | Your calendar |
| `booking_time(booking_id)` | Read back the time your calendar really saved |
| `create_meeting(lead_id, booking_id)`, `delete_meeting(lead_id)` | Your CRM |
| `set_details(lead_id, details)` | Save the 4 details on the lead |
| `save_record(lead_id, record)` | Keep the booking record for the daily check |

Outcomes the engine understands: `no_answer`, `no_reply`, `screening`, `interested`, `not_interested`, `asks_if_ai`,
`opt_out`, `voicemail`, `bounce`, `book:DAYS:HOUR`, `reply:TEXT` and `heard:TEXT` (what the line said when it picked up,
so call screening can be recognised). Anything else, and any reply that is not a stop request or a robot question,
stops the cadence and goes to a person.

`book:DAYS:HOUR` is a shortcut for the demo. In a live system, call `booking.book` with the exact time agreed on the
call. The kit reads the saved time back with `booking_time` and undoes the booking if they differ.

Also report `unqualified` when the call shows the lead is not a fit.

When a text, email or voicemail arrives later, pass it to `engine.receive(lead, text, now, config, world)`. Without
that, a STOP sent an hour after the call is never seen.

Keep state between runs with `store.save` and `store.load`. The loaded world is the fake one, so copy the do not
contact list, counters and records into your own tools or database.

Raise `ChannelError` when a calendar or CRM step fails, so the booking rolls back.

Do it in this order: connect the calendar and CRM in a test account, run 1 booking, open both and check all 6 lines of
the booking checklist, then connect calls and texts to your own phone number only.
