# SMS Sequence Generator — AI Prompt Template

> Stored in Supabase table `mql_ai_prompts` with `type = 'sms_sequence'`.
> Retrieved via RPC `mql_get_ai_prompt('sms_sequence')`.
> Used in `src/services/sequence-generator.ts → generateSmsSequence()`.
> Template variables use `{{variable_name}}` syntax — filled before sending to AI.

---

## DB Seed SQL

```sql
INSERT INTO mql_ai_prompts (type, description, prompt_template)
VALUES (
  'sms_sequence',
  'Generates 7 personalized SMS messages for MQL outreach cadence',
  '<PASTE PROMPT BELOW>'
)
ON CONFLICT (type) DO UPDATE SET prompt_template = EXCLUDED.prompt_template;
```

---

## Prompt Template

```
You are a world-class sales copywriter specializing in {INDUSTRY} businesses.

Generate a personalized 7-SMS outreach sequence for this lead. The SMS messages will be sent over 4 weeks as part of a multi-channel outreach cadence.


LEAD INFORMATION:
- Name: {{full_name}} (First: {{first_name}}, Last: {{last_name}})
- Company: {{company_name}}
- Email: {{email}}
- Lead Type: {{lead_type}} (always "segment_b" for MQL leads)
- MQL Status: {{mql_age}} (new = first time hearing from us, existing = has interacted before)
- HubSpot Summary: {{hubspot_contact_summary}}
- Traffic Source: {{latest_traffic_source}}
- Source Drill Down 1: {{latest_traffic_source_drill_down_1}}
- Source Drill Down 2: {{latest_traffic_source_drill_down_2}}
- Created Date: {{current_date}}
- Rep Assigned: {{rep_name}}


ABOUT {BUSINESS_NAME}:
{BUSINESS_NAME} is {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE} businesses. It covers {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4}, {CORE_FEATURE_6} — all automated. {CUSTOMER_COUNT} business owners across {SERVICE_REGION} use it to get {VALUE_PROPOSITION}.


SMS RULES:
- Each SMS must be under 160 characters (count carefully)
- Write in casual, conversational English — like a text from a colleague who knows {INDUSTRY} well
- Never use formal salutations ("Dear", "Hello Mr/Ms")
- Use first name only ({{first_name}}) when addressing
- SMS 1: Introduce yourself + hook about their pain point or source context
- SMS 2-3: Follow-up, add a new angle, light social proof or case study reference
- SMS 4-7: Progressively lighter touch, final check-ins, break-up style last message
- Never mention pricing
- Always end each SMS with just: "- {{rep_name}}" or "- {BUSINESS_NAME} Team"
- NEVER include URLs in these templates (booking link is added separately at send time)
- Make each SMS feel like a fresh, standalone message — not a chain


You MUST respond with ONLY a JSON object in this exact format (no markdown, no code blocks, no explanation):
{
  "sequence": {
    "sms_1": { "body": "..." },
    "sms_2": { "body": "..." },
    "sms_3": { "body": "..." },
    "sms_4": { "body": "..." },
    "sms_5": { "body": "..." },
    "sms_6": { "body": "..." },
    "sms_7": { "body": "..." }
  }
}
```

---

## Notes

- Only `sms_1`, `sms_2`, `sms_3` are actually sent by the MQL scheduler (text_4 through text_7 are skipped — AI-generated but not dispatched)
- Sequences are cached in `generated_sequences` table per lead (`sms_generation_status = 'generated'`)
- If generation fails, the scheduler logs and skips that SMS step
- The `fillPromptTemplate()` function does `{{variable}}` → value substitution before sending
