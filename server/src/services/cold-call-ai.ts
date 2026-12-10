import { getAiReply } from './ai';
import { logger } from '../utils/logger';
import { BUSINESS_NAME, BUSINESS_TIMEZONE, utcOffsetString, zonedTimeToUtcMs } from './business-config';

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. classifyHumanOrVoicemail
// ─────────────────────────────────────────────────────────────────────────────

export async function classifyHumanOrVoicemail(transcript: string): Promise<'human' | 'voicemail'> {
  const prompt = `# ROLE

You are an expert call transcript classifier.

Your ONLY task is to determine whether the call transcript indicates that the call was answered by a **human** or by a **voicemail system**.

You must analyze carefully and intelligently.

---

# INPUT

Below is the full transcript of a cold call between an AI Agent and the call recipient:

${transcript}

---

# OBJECTIVE

Determine whether the entity that answered the call was:

* A real human being
  OR
* A voicemail / automated answering system

---

# CLASSIFICATION RULES

You must follow these rules strictly and intelligently:

## Classify as "voicemail" if ANY of the following are clearly present:

* Automated greeting language (e.g., "Please leave a message after the tone", "Your call has been forwarded", "Mailbox is full", "At the tone", "Record your message", etc.)
* Robotic/system-style structured greeting without natural conversational flow
* No back-and-forth interaction
* No dynamic responses to what the Agent says
* Presence of a beep indicator or instruction to leave a message
* Pre-recorded style company greeting without interruption
* The transcript shows the Agent speaking continuously without being interrupted
* No signs of natural human thinking, hesitation, clarification, or reaction

Even if the voicemail greeting includes a person's name, classify as **voicemail** if it is clearly a recorded message.

---

## Classify as "human" ONLY if:

* There is clear two-way interaction
* The recipient responds contextually to what the Agent says
* There are natural interruptions, clarifications, objections, questions, or conversational shifts
* The responses adapt dynamically to the Agent's words
* There are natural speech markers (e.g., "uh", "yeah", "what's this about?", "who is this?", etc.)
* The recipient asks questions or makes statements that indicate live understanding

If there is even ONE clear contextual, dynamic response to the Agent, it is a **human**.

---

# IMPORTANT EDGE CASES

* If the transcript starts with a voicemail greeting and then the Agent leaves a message → classify as "voicemail".
* If the transcript includes silence or no response from the recipient → classify as "voicemail".
* If the transcript is extremely short but shows live conversational response → classify as "human".
* If uncertain, lean toward voicemail ONLY if there is zero contextual interaction.

---

# OUTPUT FORMAT (STRICT)

You must return ONLY ONE WORD:

human
OR
voicemail

No punctuation.
No explanations.
No extra text.
No formatting.
Only the single correct word.`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const result = reply.trim().toLowerCase();
    if (result === 'human' || result === 'voicemail') return result;
    return 'voicemail';
  } catch (err: unknown) {
    logger.error('classifyHumanOrVoicemail failed', { error: getErrorMessage(err) });
    return 'voicemail';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. classifyColdCallOutcome
// ─────────────────────────────────────────────────────────────────────────────

export type ColdCallOutcome =
  | 'BOOKED'
  | 'INTERESTED'
  | 'REJECTED'
  | 'REQUESTED CALLBACK'
  | 'EMAIL INFORMATION'
  | 'NOT RIGHT PERSON'
  | 'UNKNOWN';

export async function classifyColdCallOutcome(transcript: string): Promise<ColdCallOutcome> {
  const prompt = `# ROLE:

You are a strict classification engine.


## Below is a transcript of a cold call between:

- "Agent" = our AI caller
- "User" = the prospect

Transcript:

${transcript}

---

# Your task:

Classify the outcome of this call into EXACTLY ONE of the following 6 categories:

BOOKED
INTERESTED
REJECTED
REQUESTED CALLBACK
EMAIL INFORMATION
NOT RIGHT PERSON

---

CATEGORY DEFINITIONS (STRICT):

BOOKED
- ONLY if a specific appointment has been explicitly agreed upon
- A clear date AND time must be confirmed
- A proper scheduled meeting must be decided
- If they only say "call me later" → NOT BOOKED

INTERESTED
- Prospect shows interest
- But no specific date/time confirmed
- General positive intent

REJECTED
- Prospect declined
- Said not interested
- Hung up dismissively
- Clearly refused

REQUESTED CALLBACK
- Prospect asked to be called later
- No confirmed appointment
- May include vague time like "later today" or "next week"
- If no fixed calendar time agreed → this category
- If just mentioned busy, or any other reason, and didn't mention / agree to call back specifically, DO NOT CONSIDER THIS CATEGORY !

EMAIL INFORMATION
- Asked to send details via email
- Agreed to receive info by email
- Requested more info by email due to being busy

NOT RIGHT PERSON
- Said they are not the correct contact
- Asked to contact someone else
- No decision authority

---

CRITICAL OUTPUT RULES:

- Output EXACTLY ONE of the 6 labels
- Use ALL CAPS
- No punctuation
- No bold
- No explanation
- No extra text
- No newline before or after
- No reasoning
- No sentences
- No formatting
- Only the single classification word


## There is a non-negotiable distinction between:

1️⃣ REQUESTED_CALLBACK

Classify as REQUESTED_CALLBACK if the prospect:

Asks to talk later

Is busy

Requests follow-up before deciding

Has not fully heard or understood the offer

Has NOT committed to a structured meeting

Even if a time is mentioned ("call me tomorrow"), it is still a CALLBACK unless a formal meeting (Google Meet / Zoom / video call) is explicitly confirmed.

2️⃣ BOOKED

Classify as BOOKED ONLY if:

The prospect listened to the pitch

Expressed clear interest

Agreed to a structured meeting (Google Meet / Zoom / demo / strategy call)

A specific date & time was confirmed

⚠️ If unclear → default to REQUESTED_CALLBACK.

Do NOT infer booking from politeness or vague agreement.

---

If unsure, choose the closest logical category.
Never explain your answer.
Only output the single label.`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const result = reply.trim().toUpperCase();
    const valid: ColdCallOutcome[] = [
      'BOOKED', 'INTERESTED', 'REJECTED', 'REQUESTED CALLBACK', 'EMAIL INFORMATION', 'NOT RIGHT PERSON',
    ];
    if ((valid as string[]).includes(result)) return result as ColdCallOutcome;
    // Handle underscore variant
    if (result === 'REQUESTED_CALLBACK') return 'REQUESTED CALLBACK';
    if (result === 'EMAIL_INFORMATION') return 'EMAIL INFORMATION';
    if (result === 'NOT_RIGHT_PERSON') return 'NOT RIGHT PERSON';
    logger.warn('classifyColdCallOutcome: unexpected result', { result });
    return 'UNKNOWN';
  } catch (err: unknown) {
    logger.error('classifyColdCallOutcome failed', { error: getErrorMessage(err) });
    return 'UNKNOWN';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. extractColdCallAppointmentDatetime
// ─────────────────────────────────────────────────────────────────────────────

export interface ParsedDatetime {
  formattedTime: string;    // e.g. "15th January 2030 at 2:00 PM"
  localDisplay: string;   // business-time display, e.g. "January 15, 2030 at 2:00 PM"
  utcTimestampMs: number;
  utcIso: string;
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

function buildWeekCalendar(): string {
  const now = new Date();
  const lines: string[] = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(now.getTime() + i * 86400000);
    const dateStr = d.toLocaleDateString('en-GB', { timeZone: BUSINESS_TIMEZONE });
    const weekday = d.toLocaleDateString('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'long' });
    const [dd, mm, yyyy] = dateStr.split('/');
    const suffix = i === 0 ? '  ← TODAY' : i === 1 ? '  ← TOMORROW' : '';
    lines.push(`  ${weekday}: ${dd}/${mm}/${yyyy}${suffix}`);
  }
  return lines.join('\n');
}

export async function extractColdCallAppointmentDatetime(transcript: string): Promise<ParsedDatetime | null> {
  const parts = new Date().toLocaleDateString('en-GB', { timeZone: BUSINESS_TIMEZONE }).split('/');
  const timePart = new Date().toLocaleTimeString('en-US', { timeZone: BUSINESS_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  const refDateNumeric = `${parts[0]}/${parts[1]}/${parts[2]} ${timePart}`;
  const refDateReadable = new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  const weekCalendar = buildWeekCalendar();

  const prompt = `You are a precise datetime extraction engine analyzing a sales call transcript.

═══════════════════════════════════════════════════════════════
  TEMPORAL ANCHOR — READ THIS BEFORE ANYTHING ELSE
═══════════════════════════════════════════════════════════════

The call happened TODAY. Today's exact date and time (${BUSINESS_TIMEZONE}):

  ${refDateReadable}
  Numeric: ${refDateNumeric}  (DD/MM/YYYY HH:MM, 24-hour)

THE NEXT 14 DAYS — use this table to resolve day names like "Thursday", "Monday", etc.:

${weekCalendar}

══ CRITICAL DAY-NAME RULE ══════════════════════════════════════
  When someone says "[weekday]" or "this [weekday]":
    → Look it up in the table above.
    → Use the FIRST occurrence that is TODAY or in the future.
    → NEVER jump to the following week unless they explicitly say "NEXT [weekday]".
    → "tomorrow" → TODAY + 1 day (see TOMORROW row above).
    → "next week" or "next [weekday]" → find that day in the second week above.

  Example: if today is Wednesday 24/04/2030:
    "Thursday"        → 25/04/2030  (next day — NOT the following Thursday)
    "this Thursday"   → 25/04/2030  (same rule)
    "next Thursday"   → 02/05/2030  (explicitly next week)
    "tomorrow"        → 25/04/2030
    "Monday"          → 29/04/2030  (next Monday, since Wednesday is after Monday)
════════════════════════════════════════════════════════════════

═══════════════════════════════════════════════════════════════
  CALL TRANSCRIPT
═══════════════════════════════════════════════════════════════

${transcript}

═══════════════════════════════════════════════════════════════
  YOUR TASK
═══════════════════════════════════════════════════════════════

1. Find the EXACT appointment date and time agreed upon in the transcript.
2. Output the time in ${BUSINESS_TIMEZONE} time.
3. If the transcript mentions a timezone other than ${BUSINESS_TIMEZONE}, convert it:

   TIMEZONE CONVERSION TO ${BUSINESS_TIMEZONE} (account for DST differences):
   ─ {TIMEZONE_B}: ADD {OFFSET_B}h
   ─ {TIMEZONE_C}: ADD {OFFSET_C}h
   ─ {TIMEZONE_D}: ADD {OFFSET_D}h
   ─ {TIMEZONE_E}: ADD {OFFSET_E}h
   ─ {TIMEZONE_F}: ADD {OFFSET_F}h (no DST)

   Example: "11:30 AM {TIMEZONE_B}" → 11:30 + {OFFSET_B}h in ${BUSINESS_TIMEZONE} → output the converted time

4. If no timezone is mentioned → assume ${BUSINESS_TIMEZONE} time, output as-is.

═══════════════════════════════════════════════════════════════
  OUTPUT FORMAT (STRICT)
═══════════════════════════════════════════════════════════════

Exactly one line: DD/MM/YYYY HH:MM  (24-hour ${BUSINESS_TIMEZONE} time, leading zeros required)

Do NOT include: weekday name, month name, timezone, AM/PM, explanation, or any extra text.

Valid examples:
  25/04/2030 10:30
  29/04/2030 17:00
  05/05/2030 09:30

If no appointment is found, output exactly: NO_APPOINTMENT_FOUND`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const cleaned = reply.trim();
    if (cleaned === 'NO_APPOINTMENT_FOUND') return null;

    const match = cleaned.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
    if (!match) {
      logger.warn('extractColdCallAppointmentDatetime: unexpected AI format', { raw: cleaned });
      return null;
    }

    const [, dayStr, monthStr, yearStr, hourStr, minuteStr] = match;
    const day = parseInt(dayStr, 10);
    const month = parseInt(monthStr, 10);
    const year = parseInt(yearStr, 10);
    const hour = parseInt(hourStr, 10);
    const minute = parseInt(minuteStr, 10);

    const utcTimestampMs = zonedTimeToUtcMs(year, month, day, hour, minute);
    const utcIso = new Date(utcTimestampMs).toISOString();

    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const monthName = monthNames[month - 1] ?? '';
    const period = hour >= 12 ? 'PM' : 'AM';
    const displayHour = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
    const displayMinute = minute === 0 ? '00' : String(minute).padStart(2, '0');

    const formattedTime = `${ordinal(day)} ${monthName} ${year} at ${displayHour}:${displayMinute} ${period}`;
    const localDisplay = `${monthName} ${day}, ${year} at ${displayHour}:${displayMinute} ${period}`;

    return { formattedTime, localDisplay, utcTimestampMs, utcIso };
  } catch (err: unknown) {
    logger.error('extractColdCallAppointmentDatetime failed', { error: getErrorMessage(err) });
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. extractColdCallNameAndEmail
// ─────────────────────────────────────────────────────────────────────────────

export interface NameEmailResult {
  full_name: string;
  first_name: string;
  last_name: string;
  appointment_email: string;
}

export async function extractColdCallNameAndEmail(
  transcript: string,
  existingEmail: string,
): Promise<NameEmailResult> {
  const prompt = `# AI Prompt — Extract User Name and Email From Call Transcript

## Role

You are a **precise information extraction AI** that specializes in analyzing call transcripts and extracting structured data from conversations between a sales agent and a prospect.

# Persona

You behave like a **high-accuracy data extraction engine** designed for CRM automation systems.

# Context

You are given the **transcript of a phone call** between:
* **Agent** — the sales representative
* **User** — the prospect speaking with the agent

During this call, the **user successfully books an appointment**.

Important behavioral pattern of these calls:
* The **user's name is most often asked near the end of the call**
* The **user's email may also be confirmed near the end**
* The agent may **repeat or confirm both the name and email**
* The name may sometimes be **spelled letter-by-letter**
* Earlier in the conversation there may be **company names or place names** that should **NOT be mistaken for the person's name**

### Call Transcript
${transcript}

---

# Existing Email On File

Before the call started, the system already had the following **email recorded on file for the prospect**:

${existingEmail}

During the call:
* The agent may **confirm this email with the prospect**
* The prospect may **agree that this email is correct**
* OR the prospect may **reject it and provide a different email**

Your job is to determine **which email should be used to send the appointment invite**.

---

# Important Name Types In The Transcript

1. Company Names (e.g., {COMPANY_NAME_1}, {COMPANY_NAME_2}) — NOT the target
2. Place Names (e.g., {CITY}, {STATE}) — NOT the target
3. Person Names — **TARGET**

---

# Task

1. Full name of the prospect who booked the appointment
2. First name
3. Last name
4. Correct email address for the appointment invite

Reasoning steps:
1. Prioritize names confirmed near the end of the call
2. Ignore company names and place names if a person name is present
3. If the name is spelled letter by letter, reconstruct it
4. Normalize spacing and capitalization
5. Remove titles (Mr., Mrs., Dr., etc.)
6. For email: if prospect confirms existing → use it; if rejects and gives new one → use new one; if not mentioned → use existing
7. If email spoken with "at" or "dot" → reconstruct into valid format

# Fallback Rule

If you cannot identify a person's full name:
* full_name = company name
* first_name = first word of company name
* last_name = remaining words of company name

# Output Rules (Strict)

Output **ONLY** this JSON — no markdown, no explanation:
{"full_name": "...", "first_name": "...", "last_name": "...", "appointment_email": "..."}`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const stripped = reply.trim().replace(/^```(?:json)?\s*/im, '').replace(/\s*```\s*$/im, '').trim();
    const parsed = JSON.parse(stripped) as Partial<NameEmailResult>;
    return {
      full_name: parsed.full_name?.trim() ?? '',
      first_name: parsed.first_name?.trim() ?? '',
      last_name: parsed.last_name?.trim() ?? '',
      appointment_email: parsed.appointment_email?.trim() || existingEmail,
    };
  } catch (err: unknown) {
    logger.error('extractColdCallNameAndEmail failed', { error: getErrorMessage(err) });
    return { full_name: '', first_name: '', last_name: '', appointment_email: existingEmail };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. generateColdCallSummary
// ─────────────────────────────────────────────────────────────────────────────

export async function generateColdCallSummary(transcript: string): Promise<string> {
  if (!transcript) return '';
  const prompt = `# PERSONA:

- You are provided with the transcript of a call between an AI agent (representing *${BUSINESS_NAME}*) and a prospect:

${transcript}

---

# TASK:

Your task is to conduct a precise and thorough analysis of the conversation and produce a **concise yet information-dense summary**.

### Requirements:

* Clearly summarize **what occurred during the call** from start to finish.
* Explicitly determine the **prospect's level of interest** in the offer.
* Identify and include **specific statements, behaviors, or signals** from the prospect that indicate their level of interest (positive, neutral, or negative).
* Capture any **key objections, questions, or concerns** raised.
* Include any **decisions, next steps, or outcomes** discussed.

### Mandatory Rule:

* If an appointment was scheduled, you **must explicitly state the exact date and time of the appointment** as mentioned in the transcript.

### Output Constraints:

* Output **only the final summary**.
* Do **not** include headings, explanations, or any additional text outside the summary.`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    return reply.trim();
  } catch (err: unknown) {
    logger.error('generateColdCallSummary failed', { error: getErrorMessage(err) });
    return '';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. extractCallbackFollowupTime
// ─────────────────────────────────────────────────────────────────────────────

export async function extractCallbackFollowupTime(
  transcript: string,
  leadContextJson: string,
): Promise<string | null> {
  const nowLocal = new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  const offset = utcOffsetString();
  const nowLocalIso = new Date().toLocaleString('sv-SE', { timeZone: BUSINESS_TIMEZONE }).replace(' ', 'T') + offset;

  const prompt = `# follow-up scheduler prompt (${BUSINESS_TIMEZONE})

you are a follow-up scheduling engine.

# ACTUAL INPUTS TO CONSIDER NOW FOR THIS:

- now local timestamp: ${nowLocalIso}
- now local date and time: ${nowLocal}
- channel: call

- lead_context:
${leadContextJson}

- Recent call transcript:
${transcript}

---

## your job
1) read the conversation carefully and extract any follow-up intent or timing constraints.
2) decide the **single best next follow-up datetime** in **${BUSINESS_TIMEZONE} time**, with high precision.
3) output **only the final timestamp** in ${BUSINESS_TIMEZONE} time, nothing else.

## strict rules
- always schedule in **${BUSINESS_TIMEZONE} time** and output with that zone's UTC offset.
- prefer **explicit commitments** from the lead over generic heuristics.
- do not hallucinate dates.
- if the lead says "don't contact me" or asks to stop, output \`null\`.

## critical fallback rule (very important)
- if the conversation is unclear, vague, or provides **no usable timing signal at all**, schedule **7 days from now at 10:30 AM ${BUSINESS_TIMEZONE}**
- if that lands on a weekend, move to the next monday at 10:30 AM ${BUSINESS_TIMEZONE}

## date/time interpretation rules (${BUSINESS_TIMEZONE})
- "in X days" → now + X days
- "in a few days" → +7 days at 10:30 AM
- "next week" → next monday 10:30 AM
- Business day adjustment: if weekend → move to next monday 10:30 AM

## final output rule (absolute)
- output **only one value**: a single ISO-8601 timestamp with the ${BUSINESS_TIMEZONE} UTC offset on that date
- format: \`YYYY-MM-DDTHH:MM:SS${offset}\`
- no explanations, no json, no text, no labels
- if no follow-up: output the literal word: null`;

  try {
    const { reply } = await getAiReply([{ role: 'user', content: prompt }]);
    const cleaned = reply.trim();
    if (cleaned === 'null' || cleaned === '') return null;

    // Parse the offset ISO string → UTC ISO
    const parsed = new Date(cleaned);
    if (isNaN(parsed.getTime())) {
      logger.warn('extractCallbackFollowupTime: invalid date from AI', { raw: cleaned });
      // Fallback: 7 days from now at 10:30 AM business time
      return fallbackFollowupUtcIso();
    }
    return parsed.toISOString();
  } catch (err: unknown) {
    logger.error('extractCallbackFollowupTime failed', { error: getErrorMessage(err) });
    return fallbackFollowupUtcIso();
  }
}

function fallbackFollowupUtcIso(): string {
  // 7 days from now at 10:30 AM business time
  const future = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  const [year, month, day] = future
    .toLocaleDateString('sv-SE', { timeZone: BUSINESS_TIMEZONE })
    .split('-')
    .map(Number);
  return new Date(zonedTimeToUtcMs(year!, month!, day!, 10, 30)).toISOString();
}
