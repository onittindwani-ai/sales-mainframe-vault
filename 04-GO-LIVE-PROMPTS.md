# Go live prompts

Use 1 at a time. Replace the words in [BRACKETS]. Test each in a test account first.

1. "Read mainframe/channels.py and docs/CONNECT-YOUR-TOOLS.md. Write a [CALENDAR TOOL] class with is_busy, create_booking and cancel_booking. Keys come from environment variables. Write tests with a fake first."
2. "Do the same for [CRM TOOL]: create_meeting, delete_meeting, set_details. List the fields my account needs before writing code."
3. "Connect [VOICE TOOL] for calls to MY OWN number only. Map its call results to the outcomes in docs/CONNECT-YOUR-TOOLS.md."
4. "Connect [TEXT TOOL]. A STOP reply must mark the lead opted_out before anything else happens. Show me the test."
5. "Connect [EMAIL TOOL] with a bounce counter, and pause email when daily_check.should_pause_email says so."
6. "Replace the JSON state file with [DATABASE], keep 1 record per person, and add a lock so 2 workers never contact the same lead."
7. "Write a runner that loads state with mainframe/store.py, calls engine.run_tick and daily_check.run, and saves the state. Then schedule it every hour on [WHERE IT RUNS] and tell me how to stop it."
8. "Review 20 real conversations with me. For each problem, add a guard and a test, and add it to docs/BREAK-LOG.md."
