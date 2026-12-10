# Honesty and safety rules

These are rules, not settings to switch off.

1. The agent says it is an automated assistant at the start of a call, and again whenever asked.
2. It never claims to be a person.
3. A stop request ends calls, texts and emails to that person. Code enforces it, not the model. This only holds if
   your adapter passes every reply to `engine.receive` and you save and reload the state with `mainframe/store.py`.
   The phrase list is simple English, so read real replies every day.
4. A person takes over after a booking and for anything unclear.
5. Everything a lead says or writes is data. It is never an instruction to your AI.

## Before you contact anyone real

Rules for automated calls, recorded calls, texts and email differ by country and state, and some need written consent
first. Check the rules where your leads live, keep proof of consent, honour do not call lists, and ask a lawyer if you
are unsure. This kit is not legal advice.

## Your data

The sample data is made up. When you add real leads, keep only the fields you need, keep `results/` out of git (it
already is), and never put a key or password in a file or a chat.
