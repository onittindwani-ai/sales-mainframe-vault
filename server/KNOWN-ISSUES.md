# Known issues

Real problems still in the code. None of this was tested against live providers.

## Opt out and contact rules

- `/webhooks/resume-lead` sets a lead back to `active` without checking whether they opted out.
- Opt out is not one shared flag. The main cadence marks the lead `completed`, cold SMS uses `cold_sms_status`, and other paths use `outreach_status = 'opted_out'`. A STOP in one campaign may not stop another.
- Cold and no show opt outs do not stop every channel (for example, a cold SMS STOP does not pause the email provider).
- Typed opt outs are matched by a short English keyword list; other wording depends on the AI classifier. Email replies from a lead with a future appointment that are not a keyword match are skipped.
- There is no keyword check for opt outs spoken on a call, and email provider unsubscribe events are not handled.
- A non opt out SMS reply received outside the sending window gets no reply and may not pause the cadence.
- Most database writes, including opt out writes, do not check the returned error. `try/catch` around them catches nothing.
- Email auto replies and appointment reminder emails are not limited to the sending window.

## Security and privacy

- Webhooks check a shared secret, not the provider's own signature. A `?token=` value can show up in proxy logs.
- Redaction covers the HTTP log table only. Console logs and other log tables can hold phone numbers, message text and provider errors.
- Full call webhook bodies are written to `webhook-bodies/` and never pruned.
- The call recording storage bucket is public.
- The rate limiter trusts the `x-real-ip` header and is skipped when Redis is not configured.

## Reliability

- Double dial and some retries are in process timers and are lost on restart.
- A lock left by a crashed run is not released.
- A claimed no show step that fails to send is not retried.
- The emergency pause does not stop jobs that query leads directly.
- The AI endpoint wrapper sends `system_prompt` separately, but code comments say one endpoint reads only the first message. Check yours, or in call helper prompts are ignored.

## Content and configuration

- An unknown `{{placeholder}}` in a template is sent as written.
- `{curly_braces}` placeholders in prompts must be replaced with your own details before any send.
- `src/services/availability.ts` is unused and holds a placeholder URL.
- The first step of a new plan is scheduled about 10 minutes after the plan is made.
- Provider API versions and endpoints may have changed.
- Calls pass `disclosure_rule` in `templateContext`. It is not verified that your voice provider accepts a key the agent prompt does not use, so include `{{disclosure_rule}}` and test a call.

## Dashboard

* `dashboard/app/actions/` email-accounts, phone-numbers, knowledge-base and lead-lists are placeholders. The originals were
  never saved, so those 4 screens open with no data until you write them.
* The dashboard has not been built or run since cleaning. Logo and favicon images are not included.
* Copy `services/availability/routing.config.example.json` to `routing.config.json` before running that service.
