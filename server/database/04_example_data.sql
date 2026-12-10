-- 04_example_data.sql
-- Neutral example rows the application needs in order to start. Replace the text,
-- timings and campaign ids with your own before sending anything.
-- Existing rows are never overwritten.

-- Message templates for text_1 .. text_7
INSERT INTO mql_sms_sequences (sequence_key, message_template, notes) VALUES
  ('text_1', 'Hi {{first_name}}, I just tried to call you about {{company_name}}. Is there a good time for a short chat?', 'Example'),
  ('text_2', 'Hi {{first_name}}, following up on my call. Would a short call this week suit you?', 'Example'),
  ('text_3', 'Hi {{first_name}}, still happy to connect about {{company_name}}. Reply with a time and I will set it up.', 'Example'),
  ('text_4', 'Hi {{first_name}}, checking in once more. Reply YES if a short call would help.', 'Example'),
  ('text_5', 'Hi {{first_name}}, if now is not the right time, just tell me when would be better.', 'Example'),
  ('text_6', 'Hi {{first_name}}, one more follow up about {{company_name}}. Would a short call be useful?', 'Example'),
  ('text_7', 'Hi {{first_name}}, this is my last message for now. Reply any time if you would like to talk.', 'Example')
ON CONFLICT (sequence_key) DO NOTHING;

-- Email steps, then the campaign for each lead type. Set instantly_campaign_id yourself.
INSERT INTO mql_email_sequences (sequence_key, lead_type, campaign_name, notes) VALUES
  ('email_1', NULL, 'Example email 1', 'Example step'),
  ('email_2', NULL, 'Example email 2', 'Example step'),
  ('email_3', NULL, 'Example email 3', 'Example step'),
  ('email_4', NULL, 'Example email 4', 'Example step'),
  ('email_5', NULL, 'Example email 5', 'Example step'),
  ('email_6', NULL, 'Example email 6', 'Example step'),
  ('email_7', NULL, 'Example email 7', 'Example step'),
  ('campaign_new', 'new', 'Example campaign: new', 'Lead type mapping'),
  ('campaign_existing', 'existing', 'Example campaign: existing', 'Lead type mapping'),
  ('campaign_info_request', 'info_request', 'Example campaign: info_request', 'Lead type mapping')
ON CONFLICT (sequence_key) DO NOTHING;

-- Cadences. mql_new and mql_existing: {"day_N": [actions]} read by /api/generate-outreach-plan.
-- noshow_standard: {"steps": [...]} read by /api/generate-noshow-plan.
INSERT INTO mql_cadence_config (cadence_name, description, schedule) VALUES
  ('mql_new', 'Example cadence for new leads', '{"day_1":["call_1","text_1","email_1"],"day_3":["call_2","text_2"],"day_5":["call_3","text_3"],"day_8":["call_4"],"day_12":["call_5"]}'::jsonb),
  ('mql_existing', 'Example cadence for existing leads', '{"day_1":["call_1","text_1","email_1"],"day_4":["call_2","text_2"],"day_9":["call_3","text_3"]}'::jsonb),
  ('noshow_standard', 'Example no show cadence: calls on steps 1, 3, 5 and texts on 2, 4, 6', '{"steps":[{"step_number":1,"day_number":1,"action_type":"call"},{"step_number":2,"day_number":1,"action_type":"sms"},{"step_number":3,"day_number":2,"action_type":"call"},{"step_number":4,"day_number":2,"action_type":"sms"},{"step_number":5,"day_number":4,"action_type":"call"},{"step_number":6,"day_number":4,"action_type":"sms"}]}'::jsonb)
ON CONFLICT (cadence_name) DO NOTHING;

-- Closed lost cadence: {"weeks": [{"week", "days": [{"day", "steps"}]}]}
INSERT INTO closed_lost_cadence_config (cadence_key, description, schedule) VALUES
  ('closed_lost_standard', 'Example 4 week cadence', '{"weeks":[{"week":1,"days":[{"day":1,"steps":[{"step":1,"action":"call_1"},{"step":2,"action":"text_1","offset_minutes":10}]},{"day":3,"steps":[{"step":3,"action":"email_1"}]}]},{"week":2,"days":[{"day":1,"steps":[{"step":4,"action":"call_2"},{"step":5,"action":"text_2","offset_minutes":10}]},{"day":3,"steps":[{"step":6,"action":"email_2"}]}]},{"week":3,"days":[{"day":1,"steps":[{"step":7,"action":"call_3"},{"step":8,"action":"text_3","offset_minutes":10}]},{"day":3,"steps":[{"step":9,"action":"email_3"}]}]},{"week":4,"days":[{"day":1,"steps":[{"step":10,"action":"call_4"},{"step":11,"action":"text_4","offset_minutes":10}]},{"day":3,"steps":[{"step":12,"action":"email_4"}]}]}]}'::jsonb)
ON CONFLICT (cadence_key) DO NOTHING;

-- Cold SMS: three steps, each with one or more messages sent in key order.
INSERT INTO cold_sms_sequences (sequence_key, step_number, sub_messages, offset_hours_after_prev) VALUES
  ('sms_1', 1, '{"message_1":"Hi {{first_name}}, I had a quick question about {{company_name}}.","message_2":"Would a short call this week be useful?"}'::jsonb, 0),
  ('sms_2', 2, '{"message_1":"Hi {{first_name}}, following up on my note about {{company_name}}."}'::jsonb, 48),
  ('sms_3', 3, '{"message_1":"Hi {{first_name}}, last note from me. Reply any time if you would like to talk."}'::jsonb, 72)
ON CONFLICT (sequence_key) DO NOTHING;

-- AI prompts. {{double_brace}} fields are filled at runtime.
INSERT INTO mql_ai_prompts (type, prompt_template, description) VALUES
  ('email_sequence', 'Write 4 short, friendly follow up emails asking for a call. No invented facts.
Lead: {{first_name}} {{last_name}}, company: {{company_name}}.
Context: {{hubspot_contact_summary}}
Booking link: {{booking_link}}
Reply with JSON only, no markdown, in exactly this shape:
{"sequence": {"email_1": {"subject": "", "body": ""}, "email_2": {"subject": "", "body": ""}, "email_3": {"subject": "", "body": ""}, "email_4": {"subject": "", "body": ""}}}', 'Example email sequence prompt'),
  ('sms_sequence', 'Write 3 short, friendly text messages asking for a call. No links, no invented facts.
Lead: {{first_name}} {{last_name}}, company: {{company_name}}.
Context: {{hubspot_contact_summary}}
Sign as {{rep_name}} if it is not blank.
Reply with JSON only, no markdown, in exactly this shape:
{"sequence": {"sms_1": {"body": ""}, "sms_2": {"body": ""}, "sms_3": {"body": ""}}}', 'Example SMS sequence prompt')
ON CONFLICT (type) DO NOTHING;

INSERT INTO no_show_ai_prompts (type, prompt_template, description) VALUES
  ('noshow_sms_sequence', 'Write 3 short, kind text messages offering to rebook. Never blame the lead.
Lead: {{first_name}}, company: {{company_name}}. They missed a meeting on {{appointment_date}}.
Context: {{hubspot_contact_summary}}
Reply with JSON only, no markdown, in exactly this shape:
{"sequence": {"sms_1": {"body": ""}, "sms_2": {"body": ""}, "sms_3": {"body": ""}}}', 'Example no show SMS prompt'),
  ('noshow_email_sequence', 'Write 3 short, kind emails offering to rebook. Never blame the lead.
Lead: {{first_name}}, company: {{company_name}}. They missed a meeting on {{appointment_date}}.
Context: {{hubspot_contact_summary}}
Reply with JSON only, no markdown, in exactly this shape:
{"sequence": {"email_1": {"subject": "", "body": ""}, "email_2": {"subject": "", "body": ""}, "email_3": {"subject": "", "body": ""}}}', 'Example no show email prompt'),
  ('noshow_voicemail_sequence', 'Write 2 voicemail scripts of under 20 seconds offering to rebook.
Lead: {{first_name}}, company: {{company_name}}. They missed a meeting on {{appointment_date}}.
Context: {{hubspot_contact_summary}}
Reply with JSON only, no markdown, in exactly this shape:
{"sequence": {"vm_1": {"script": ""}, "vm_2": {"script": ""}}}', 'Example no show voicemail prompt')
ON CONFLICT (type) DO NOTHING;

-- Closed lost prompts. {single_brace} fields are yours to fill in.
INSERT INTO closed_lost_ai_prompts (type, prompt_template, description)
VALUES
  ('closed_lost_sms_sequence', '# Closed Lost SMS Sequence Prompt

Write 4 standalone SMS messages for a lead whose deal was marked closed lost. Each one is sent after an unanswered call and must make sense on its own.

Goal: sound like a person who remembers the earlier conversation, not like a campaign.

No links of any kind.

## Business context
{business_description}

## Variables
- {{first_name}}: first name
- {{company_name}}: the lead''s business
- {{lead_type}}: the lead''s segment
- {{rep_name}}: rep who worked this deal, may be blank
- {{deal_lost_reason}}: why the deal was closed lost, drives the angle
- {{deal_age_days}}: days since it closed, drives the tone
- {{deal_name}}: deal name, context only
- {{close_date}}: date it closed
- {{latest_traffic_source_drill_down_2}}: original campaign, if known

## Contact summary
> {{hubspot_contact_summary}}

Read it in full before writing. It is the most important input.

## Hard skip rule
If {{deal_lost_reason}} is "Not a target business", output exactly:
{"skip": true, "reason": "Not a target business"}
and stop.

## Deal age buckets
- fresh (0 to 30 days): a direct follow up
- medium (31 to 180 days): acknowledge the gap, mention what is new
- cold (181 days or more): reintroduce yourself, mention the earlier contact

## Reason routing
- "No capacity": show that it reduces their workload
- "Bad timing": ask lightly whether timing is better now
- "Budget": talk about value for cost
- "Product gap": say what has improved, only if true
- "No response": soft, low pressure re-entry

## Proof points
{proof_points}
Use only these. Never invent numbers, customers or results.

## Structure
1. Open with "Hey {{first_name}}, just tried calling you." Then one specific detail from the contact summary, placed in time using the close date. End by asking for a short call.
2. Why {business_name} exists, with one proof point. End by asking if they have time to talk.
3. One capability relevant to their situation. End with a light question.
4. Short, warm final note that leaves the door open.

## Rules
- SMS 1 to 3 under 320 characters, SMS 4 under 200
- Plain text, no markdown, no dashes
- First name once, at the start of SMS 1 only
- Never mention internal systems or how you found them
- Sign off every SMS with {{rep_name}} on its own line (omit if blank)

## Output: JSON only, no preamble
{
  "lead": {"first_name": "", "company_name": "", "lead_type": "", "deal_lost_reason": "", "deal_age_bucket": "fresh or medium or cold", "mode": "skip or active"},
  "sequence": {
    "sms_1": {"body": "", "char_count": 0},
    "sms_2": {"body": "", "char_count": 0},
    "sms_3": {"body": "", "char_count": 0},
    "sms_4": {"body": "", "char_count": 0}
  }
}
Use \n for line breaks inside strings.

## Check before output
1. Skip rule applied if it matches
2. SMS 1 uses a real detail from the summary and the close date
3. Angle matches the reason, tone matches the age bucket
4. No links, no dashes, no invented facts
5. Length limits met and char_count accurate', 'Closed Lost SMS sequence generation prompt'),
  ('closed_lost_email_sequence', '# Closed Lost Email Sequence Prompt

Write a re-engagement sequence of 4 emails, sent in one thread, for a lead whose deal was marked closed lost.

Booking link: {booking_link}

## Business context
{product_description}

## Variables
- {{first_name}}: used in every greeting
- {{last_name}}: last name
- {{email}}: recipient address
- {{company_name}}: the lead''s business
- {{rep_name}}: rep who worked this deal, may be blank
- {{lead_type}}: the lead''s segment
- {{deal_lost_reason}}: why the deal was closed lost
- {{deal_age_days}}: days since it closed
- {{deal_name}}: deal name, context only
- {{close_date}}: date it closed
- {{latest_traffic_source_drill_down_2}}: original campaign, if known

## Contact summary
> {{hubspot_contact_summary}}

Read it in full before writing. It is the most important input.

## Hard skip rule
If {{deal_lost_reason}} is "Not a target business", output exactly:
{"skip": true, "reason": "Not a target business"}
and stop. Write no emails.

## Deal age buckets
- fresh (0 to 30 days): personal follow up
- medium (31 to 180 days): acknowledge the gap
- cold (181 days or more): reintroduce yourself, mention the earlier contact

## Reason routing
- "No capacity": ease and speed of getting started
- "Bad timing": softest re-engagement
- "Budget": value for cost
- "Product gap": what has improved, only if true
- "No response": soft re-entry, no assumptions

## Subject line
{email_subject}

## Proof points
{proof_points}
Use only these. Never invent numbers, customers or results.

## Structure
1. Personal re-engagement. First line of the body refers to a specific detail from the contact summary. Include the booking link.
2. One proof point and why {business_name} exists. Include the booking link.
3. One difference from the usual alternative: {differentiator}. No link.
4. Breakup note, 3 to 4 lines, warm, no link.

## Rules
- Every email starts with a greeting using {{first_name}} on its own line
- 4 to 5 short lines per body, separated by blank lines
- No dashes, no sign off, no time slots
- Never mention internal systems or how you found them

## Output: JSON only, no preamble
{
  "lead": {"first_name": "", "last_name": "", "email": "", "company_name": "", "lead_type": "", "deal_lost_reason": "", "deal_age_bucket": "fresh or medium or cold", "mode": "skip or active"},
  "sequence": {
    "email_1": {"subject": "", "body": ""},
    "email_2": {"subject": "RE: [auto]", "body": ""},
    "email_3": {"subject": "RE: [auto]", "body": ""},
    "email_4": {"subject": "RE: [auto]", "body": ""}
  }
}
Use \n\n between lines in body fields.

## Check before output
1. Skip rule applied if it matches
2. Email 1 uses a real detail from the summary
3. Angle matches the reason, tone matches the age bucket
4. Booking link in emails 1 and 2 only
5. No dashes, no sign offs, no invented facts', 'Closed Lost email sequence generation prompt')
ON CONFLICT (type) DO NOTHING;
