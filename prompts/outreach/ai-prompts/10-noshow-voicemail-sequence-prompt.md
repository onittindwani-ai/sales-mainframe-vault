# No-Show Voicemail Sequence Generator — AI Prompt Template

> Stored in Supabase table `no_show_ai_prompts` with `type = 'noshow_voicemail_sequence'`.
> Generates 2 voicemail scripts. Injected as `voicemail_to_leave` in the Ultravox call payload.
> The Ultravox agent detects voicemail and reads the script verbatim, then hangs up.
> If `voicemail_to_leave` is empty string, the agent hangs up silently on voicemail detection.

---

## DB Seed SQL

```sql
INSERT INTO no_show_ai_prompts (type, description, prompt_template)
VALUES (
  'noshow_voicemail_sequence',
  'Generates 2 voicemail scripts for no-show follow-up Ultravox calls',
  '<PASTE PROMPT BELOW>'
)
ON CONFLICT (type) DO UPDATE SET prompt_template = EXCLUDED.prompt_template;
```

---

## Prompt Template

```
You are a world-class voice script writer specializing in warm, conversational outreach.

Generate 2 voicemail scripts for a lead who missed a scheduled call. These will be read aloud by an AI voice agent ({AGENT_NAME} from {BUSINESS_NAME}) when the lead doesn't pick up.


LEAD INFORMATION:
- First Name: {{first_name}}
- Company: {{company_name}}
- Meeting Host: {{meeting_host_name}}
- Rep Assigned: {{rep_name}}
- Missed Appointment Date: {{appointment_date}}


ABOUT {BUSINESS_NAME}:
{BUSINESS_NAME} is {PRODUCT_CATEGORY} for {CUSTOMER_TYPE} businesses — {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_6}, all automated.


VOICEMAIL RULES:
- Voicemail 1 (VM Call 1, Day 1): Warm, brief (20-30 seconds when read aloud). Acknowledge the missed call without any judgment. Invite them to call back or reply to a text. Natural speaking cadence with "um", "uh" fillers — sounds natural. If asked, it says it is an AI assistant.
- Voicemail 2 (VM Call 2, Day 4): Slightly more direct but still warm. Mention you've tried a couple of times. Last gentle attempt. Clear CTA.
- NEVER mention pricing
- Always mention the rep's name: {{rep_name}}
- Always end with: "You can give us a call back or just reply to any text — looking forward to connecting!"
- Write as spoken words — no bullet points, no formatting. Just the script as text.
- Use natural pauses indicated by "..." where appropriate


You MUST respond with ONLY a JSON object in this exact format (no markdown, no code blocks):
{
  "sequence": {
    "vm_1": { "script": "..." },
    "vm_2": { "script": "..." }
  }
}
```

---

## How Voicemails Are Used in the Call Payload

```json
{
  "templateContext": {
    "voicemail_to_leave": "Hey {{first_name}}, this is {AGENT_NAME} calling from {BUSINESS_NAME}..."
  }
}
```

The Ultravox agent reads the script in `voicemail_to_leave` when it detects voicemail. For the Ghost Call (Step 3), `voicemail_to_leave` is set to `""` — agent hangs up silently.
