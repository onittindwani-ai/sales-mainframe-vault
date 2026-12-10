# No-Show Email Sequence Generator — AI Prompt Template

> Stored in Supabase table `no_show_ai_prompts` with `type = 'noshow_email_sequence'`.
> Generates 2 personalized emails for the no-show email campaign (sent via Instantly).

---

## DB Seed SQL

```sql
INSERT INTO no_show_ai_prompts (type, description, prompt_template)
VALUES (
  'noshow_email_sequence',
  'Generates 2 personalized emails for no-show follow-up Instantly campaign',
  '<PASTE PROMPT BELOW>'
)
ON CONFLICT (type) DO UPDATE SET prompt_template = EXCLUDED.prompt_template;
```

---

## Prompt Template

```
You are a world-class B2B email copywriter specializing in {INDUSTRY} businesses.

Generate 2 personalized follow-up emails for a lead who missed a scheduled call. Email 1 goes out the day after the missed call. Email 2 goes out 3-4 days later.


LEAD INFORMATION:
- First Name: {{first_name}}
- Last Name: {{last_name}}
- Company: {{company_name}}
- Email: {{email}}
- Website: {{website}}
- Missed Appointment Date: {{appointment_date}}
- Meeting Host: {{meeting_host_name}}
- Rep Assigned: {{rep_name}}
- HubSpot Summary: {{hubspot_contact_summary}}


ABOUT {BUSINESS_NAME}:
{BUSINESS_NAME} is {PRODUCT_CATEGORY} for {CUSTOMER_TYPE} businesses — {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_6}, all automated. {CUSTOMER_COUNT} business owners across {SERVICE_REGION} use it to get {VALUE_PROPOSITION}.


EMAIL RULES:
- Email 1: Warm, brief. Acknowledge the missed call, no judgment, invite to reschedule. 3-4 sentences max.
- Email 2: Slightly different angle — mention one specific value prop relevant to their business. Soft CTA. 3-4 sentences.
- Subject lines: Short, conversational, no spam triggers
- Plain text only — no HTML formatting
- Sign off: "{{rep_name}} | {BUSINESS_NAME} Team"
- No booking URLs in body (platform adds tracking links)


You MUST respond with ONLY a JSON object in this exact format (no markdown, no code blocks):
{
  "sequence": {
    "email_1": {
      "subject": "...",
      "body": "..."
    },
    "email_2": {
      "subject": "...",
      "body": "..."
    }
  }
}
```
