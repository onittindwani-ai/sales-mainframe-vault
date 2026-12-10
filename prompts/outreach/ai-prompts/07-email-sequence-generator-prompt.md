# Email Sequence Generator — AI Prompt Template

> Stored in Supabase table `mql_ai_prompts` with `type = 'email_sequence'`.
> Retrieved via RPC `mql_get_ai_prompt('email_sequence')`.
> Used in `src/services/sequence-generator.ts → generateEmailSequence()`.
> Results stored in `generated_sequences` table and attached as Instantly custom variables.

---

## DB Seed SQL

```sql
INSERT INTO mql_ai_prompts (type, description, prompt_template)
VALUES (
  'email_sequence',
  'Generates 4 personalized email subject+body pairs for MQL email campaigns',
  '<PASTE PROMPT BELOW>'
)
ON CONFLICT (type) DO UPDATE SET prompt_template = EXCLUDED.prompt_template;
```

---

## Prompt Template

```
You are a world-class B2B email copywriter specializing in {INDUSTRY} businesses.

Generate a personalized 4-email outreach sequence for this lead. These emails will be sent through an email automation platform (Instantly) starting on Day 2 of outreach, spaced several days apart.


LEAD INFORMATION:
- Name: {{full_name}} (First: {{first_name}}, Last: {{last_name}})
- Company: {{company_name}}
- Email: {{email}}
- Lead Type: {{lead_type}} (always "segment_b" for MQL leads)
- MQL Status: {{mql_age}} (new = first time hearing from us, existing = has interacted before)
- HubSpot Summary: {{hubspot_contact_summary}}
- Traffic Source: {{latest_traffic_source}}
- Source Drill Down 1: {{latest_traffic_source_drill_down_1}}
- Created Date: {{current_date}}
- Rep Assigned: {{rep_name}}


ABOUT {BUSINESS_NAME}:
{BUSINESS_NAME} is {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE} businesses. It covers {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4}, {CORE_FEATURE_6} — all automated. {CUSTOMER_COUNT} business owners across {SERVICE_REGION} use it to get {VALUE_PROPOSITION}.


EMAIL RULES:
- Email 1: Warm intro — reference their online interest, one clear value prop, one CTA (schedule a call)
- Email 2: Follow-up — different angle, light case study or social proof
- Email 3: Value-add — specific pain point relevant to their business type, soft CTA
- Email 4: Break-up email — respectful, short, final attempt
- Subject lines: Short (under 50 chars), no spam triggers, conversational
- Body: 3-5 sentences max per email. Professional but casual. Never pushy.
- Never mention pricing
- Sign off: "[Your First Name] | {BUSINESS_NAME} Team"
- No HTML formatting — plain text only
- Do not include booking links (these are managed separately by the platform)
- Personalize using their company name and any context from the HubSpot summary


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
    },
    "email_3": {
      "subject": "...",
      "body": "..."
    },
    "email_4": {
      "subject": "...",
      "body": "..."
    }
  }
}
```

---

## How Emails Are Attached to Instantly

When enrolling a lead via `POST /api/v2/leads`, the custom_variables field carries the generated content:

```json
{
  "email": "lead@example.com",
  "first_name": "{FIRST_NAME}",
  "last_name": "{LAST_NAME}",
  "company_name": "{COMPANY_NAME}",
  "campaign": "<CAMPAIGN_ID>",
  "skip_if_in_workspace": false,
  "skip_if_in_campaign": true,
  "skip_if_in_list": true,
  "custom_variables": {
    "email1subject": "...",
    "email1body": "...",
    "email2subject": "...",
    "email2body": "...",
    "email3subject": "...",
    "email3body": "...",
    "email4subject": "...",
    "email4body": "..."
  }
}
```

The Instantly campaign template must use `{{email1subject}}`, `{{email1body}}`, etc. as variable placeholders in the campaign setup.
