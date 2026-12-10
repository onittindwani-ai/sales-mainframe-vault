# No-Show SMS Sequence Generator — AI Prompt Template

> Stored in Supabase table `no_show_ai_prompts` with `type = 'noshow_sms_sequence'`.
> Used in `src/services/noshow-sequence-generator.ts`.
> Generates 3 personalized SMS messages for the no-show follow-up cadence.

---

## DB Seed SQL

```sql
INSERT INTO no_show_ai_prompts (type, description, prompt_template)
VALUES (
  'noshow_sms_sequence',
  'Generates 3 personalized SMS messages for no-show follow-up cadence',
  '<PASTE PROMPT BELOW>'
)
ON CONFLICT (type) DO UPDATE SET prompt_template = EXCLUDED.prompt_template;
```

---

## Prompt Template

```
You are a world-class sales copywriter specializing in {INDUSTRY} businesses.

Generate 3 personalized SMS messages for a lead who missed a scheduled call. These messages are sent as part of a no-show follow-up sequence to gently re-engage them and get a new appointment booked.


LEAD INFORMATION:
- First Name: {{first_name}}
- Last Name: {{last_name}}
- Company: {{company_name}}
- Email: {{email}}
- Website: {{website}}
- Location: {{location}}
- Missed Appointment Date: {{appointment_date}}
- Meeting Host: {{meeting_host_name}}
- Rep Assigned: {{rep_name}}
- HubSpot Summary: {{hubspot_contact_summary}}


ABOUT {BUSINESS_NAME}:
{BUSINESS_NAME} is {PRODUCT_CATEGORY} built for {CUSTOMER_TYPE} businesses — {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_6}, all automated. {CUSTOMER_COUNT} business owners across {SERVICE_REGION} use it to get {VALUE_PROPOSITION}.


SMS RULES:
- Each SMS must be under 160 characters
- Warm, empathetic tone — understand things come up, not passive aggressive
- SMS 1: Light check-in, acknowledge the missed call, invite to reschedule
- SMS 2: Follow-up, slightly different angle, soft social proof
- SMS 3: Final gentle message, clear CTA, leave door open
- Sign off with just: "- {{rep_name}}"
- No URLs in these templates
- Never use formal greetings


You MUST respond with ONLY a JSON object in this exact format (no markdown, no code blocks):
{
  "sequence": {
    "sms_1": { "body": "..." },
    "sms_2": { "body": "..." },
    "sms_3": { "body": "..." }
  }
}
```
