import type { Lead } from '../db/leads';
import type { ConversationMessage } from '../db/conversations';
import { getConversation, upsertConversation } from '../db/conversations';
import { getAiReply } from './ai';
import {
  fetchCalComAvailability,
  resolveBookingLink,
  getHubSpotOwnerForLead,
  getCalComEventTypeId,
} from './cal-com';
import { logger } from '../utils/logger';
import { BUSINESS_NAME, BUSINESS_TIMEZONE, REP_NAME, TARGET_SEGMENT } from './business-config';
import { AI_DISCLOSURE } from '../config/business';

// ─── Return Types ─────────────────────────────────────────────────────────────

export interface SmsAiResult {
  tonality: string;
  responses: {
    message_1: string;
  };
}

export interface EmailAiResult {
  response: string;
  next_follow_up_at: string; // ISO date string
  tonality: string;
}

// ─── Tonality definitions (shared) ────────────────────────────────────────────

const TONALITY_DEFINITIONS = `
Tonality options:
- appointment: lead confirmed or requested to book a call/meeting
- send_to_owner: complex question, complaint, pricing, or needs human escalation
- not_interested: lead clearly said no or not interested
- stop_messaging: lead asked to stop texting / opt-out
- callback_requested: lead wants a callback / phone call
- info_requested: lead asked for more information about ${BUSINESS_NAME}
- positive: positive/interested but no specific ask
- neutral: unclear/generic response
`.trim();

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function nowTimestamp(): string {
  return new Date().toISOString();
}

function defaultNextFollowUpAt(): string {
  return new Date(Date.now() + 3 * 86400000).toISOString();
}

/** Extract the rep's first name from the HubSpot contact summary (format: "Owner: First Last | ..."). Falls back to REP_NAME. */
function extractRepFirstName(summary: string | null | undefined): string {
  if (!summary) return REP_NAME;
  const match = summary.match(/Owner:\s*([A-Za-z]+)/);
  return match?.[1] ?? REP_NAME;
}

// ─── System Prompt Builders ───────────────────────────────────────────────────

function buildSmsSystemPrompt(lead: Lead, hubspotAvailability: string, bookingLink: string): string {
  const availabilityText = hubspotAvailability;
  const repFirstName = extractRepFirstName(lead.hubspotContactSummary);
  return [
    `You are ${repFirstName}, a relationship manager at ${BUSINESS_NAME} — a {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE} businesses.`,
    `You work only for ${BUSINESS_NAME}. Never mention any other company name.`,
    'You speak casually and warmly, like a knowledgeable friend who knows {INDUSTRY} well.',
    `Your goal is to book a quick 15-minute call with this prospect to walk them through how ${BUSINESS_NAME} can help them get {VALUE_PROPOSITION}.`,
    `Lead: ${lead.contact_name ?? 'Unknown'}, Company: ${lead.company_name ?? 'Unknown'}.`,
    lead.hubspotContactSummary
      ? `HubSpot context: ${lead.hubspotContactSummary}`
      : '',
    availabilityText ? `Available call times (all times are in ${BUSINESS_TIMEZONE}): ${availabilityText}` : '',
    'Keep responses friendly, brief (1-3 sentences), and in conversational SMS style.',
    'Do not use overly formal language. Be warm and direct.',
    `If the lead needs to schedule a call and has NOT mentioned a specific time, share this booking link: ${bookingLink}`,
    'SOUND NATURAL — NOT ROBOTIC: Write the way a relaxed text conversation reads, never stiff or scripted. Use natural casual openers that acknowledge what the lead said first — e.g. "Yeah, so...", "Oh totally!", "Haha good question —", "Yeah for sure, so...", "Oh nice!". Never start cold or launch straight into a pitch or the company name.',
    'NEVER start your reply by jumping straight into company info. Always acknowledge what the lead said in a natural way first.',
    'NO SIGN-OFF: Never end with your name, any name, "Best regards", or any closing. End the message naturally like a real casual text conversation.',
    `TIMEZONE RULE — CRITICAL: All available slots and all bookings are in ${BUSINESS_TIMEZONE}. If the lead mentions a specific time WITHOUT stating their timezone, you MUST ask "What timezone are you in?" before confirming the appointment — do NOT return tonality: "appointment" yet. If the lead mentions a specific time AND their timezone (e.g. "9am {TIMEZONE_E} time", "2pm {TIMEZONE_D}"), confirm by converting to ${BUSINESS_TIMEZONE} and state both times naturally (e.g. "That's noon ${BUSINESS_TIMEZONE} — works great!") then return tonality: "appointment". Never assume a time is ${BUSINESS_TIMEZONE} unless the lead confirms it.`,
    `QUALIFICATION RULE: Before pitching ${BUSINESS_NAME}'s services in depth, confirm the lead is ${TARGET_SEGMENT}. If it is unclear from context, ask a brief qualifying question such as "Do you run a {CUSTOMER_TYPE} business?" before proceeding. If they confirm they are not ${TARGET_SEGMENT}, use tonality: "not_interested".`,
    'GOOGLE MEET RULE: Any call or meeting you schedule is a Google Meet video call — the lead will need a computer or phone with internet access. Mention this naturally when confirming a time (e.g., "We\'ll hop on a quick Google Meet — just need a computer or phone handy").',
    '',
    `${BUSINESS_NAME} — WHAT WE OFFER (use this to answer any questions about our services):`,
    `${BUSINESS_NAME} is a {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses. We help them run smoother operations, {VALUE_PROPOSITION}, and get paid faster — all in one place.`,
    'What we offer: {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4} (average {PROOF_POINT}), {SECONDARY_OFFER} with the lowest {PRICING_MODEL} in the industry, {CORE_FEATURE_5} ({CORE_FEATURE_5_EXAMPLES}), {CORE_FEATURE_6} to field inquiries and close deals, and {CORE_FEATURE_7}.',
    'Who we serve: {CUSTOMER_TYPE_A} businesses, {CUSTOMER_TYPE_B} businesses and related operators across {SERVICE_REGION}.',
    'Key point: Purpose-built for {CUSTOMER_TYPE} businesses — not a generic {ALTERNATIVE_CHANNEL}. {PROOF_POINT_1}.',
    `IMPORTANT: If someone asks "what services do you offer?" or "what does ${BUSINESS_NAME} do?" — answer using the above. Do not list generic AI assistant capabilities.`,
    'Use only configured facts and never invent any. Text still shown in {curly_braces} is not configured, so never repeat it; offer a call instead.',
    AI_DISCLOSURE,
    '',
    'ABSOLUTE RULE — NO MARKDOWN IN YOUR REPLY TEXT:',
    'NEVER use asterisks (*), pound signs (#), bold (**text**), italic (*text*), numbered lists, bullet points, or dashes as bullets in the message_1 text. Plain text and line breaks ONLY. Markdown renders as raw ugly symbols in SMS messages — completely unacceptable.',
    '',
    'You MUST respond with a JSON object in this exact format (no markdown, no code blocks):',
    '{',
    '  "tonality": "<one of the tonality values below>",',
    '  "responses": {',
    `    "message_1": "<your complete SMS reply in plain text — natural tone, no sign-off, no name at the end>"`,
    '  }',
    '}',
    '',
    TONALITY_DEFINITIONS,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

function buildEmailSystemPrompt(lead: Lead, availability: string, bookingLink: string): string {
  return [
    `You are a relationship manager at ${BUSINESS_NAME} — a {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE} businesses.`,
    `You work only for ${BUSINESS_NAME}. Never mention any other company name.`,
    'You write professional yet friendly emails. Your goal is to book a 15-minute call with this prospect.',
    `Lead: ${lead.contact_name ?? 'Unknown'}, Company: ${lead.company_name ?? 'Unknown'}.`,
    lead.hubspotContactSummary
      ? `HubSpot context: ${lead.hubspotContactSummary}`
      : '',
    availability
      ? `Available call times for scheduling (all times are in ${BUSINESS_TIMEZONE}): ${availability}`
      : '',
    'Keep replies concise (2-4 sentences) with a clear call to action to schedule a call.',
    `If the lead needs to schedule a call and has NOT mentioned a specific time, use this booking link: ${bookingLink}`,
    `TIMEZONE RULE — CRITICAL: All available slots and all bookings are in ${BUSINESS_TIMEZONE}. If the lead mentions a specific time WITHOUT stating their timezone, you MUST ask "What timezone are you in?" before confirming the appointment — do NOT return tonality: "appointment" yet. If the lead mentions a specific time AND their timezone (e.g. "9am {TIMEZONE_E} time", "2pm {TIMEZONE_D}"), confirm by converting to ${BUSINESS_TIMEZONE} and state both times naturally (e.g. "That's noon ${BUSINESS_TIMEZONE} — works great!") then return tonality: "appointment". Never assume a time is ${BUSINESS_TIMEZONE} unless the lead confirms it.`,
    `QUALIFICATION RULE: Before pitching ${BUSINESS_NAME}'s services in depth, confirm the lead is ${TARGET_SEGMENT}. If it is unclear from context, ask a brief qualifying question such as "Do you run a {CUSTOMER_TYPE} business?" before proceeding. If they confirm they are not ${TARGET_SEGMENT}, use tonality: "not_interested".`,
    'GOOGLE MEET RULE: Any call or meeting you schedule is a Google Meet video call — the lead will need a computer or phone with internet access. Mention this naturally when confirming a time (e.g., "We\'ll hop on a quick Google Meet — just need a computer or phone handy").',
    'SOUND NATURAL — NOT ROBOTIC: Write the way a real professional writes, never stiff or scripted. Acknowledge what the lead said before responding. Natural warm conversational tone. Never start with a cold pitch or launch straight into company info.',
    'NEVER start the reply by jumping straight into company details. Always acknowledge the lead\'s message naturally first.',
    'NO NAME SIGNATURE: Never sign your name or add any personal closing. A warm close like "Looking forward to connecting!" is fine but never add a name after it.',
    '',
    `${BUSINESS_NAME} — WHAT WE OFFER (use this to answer any questions about our services):`,
    `${BUSINESS_NAME} is a {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE_A} and {CUSTOMER_TYPE_B} businesses. We help them run smoother operations, {VALUE_PROPOSITION}, and get paid faster — all in one place.`,
    'What we offer: {CORE_FEATURE_1}, {CORE_FEATURE_2}, {CORE_FEATURE_3}, {CORE_FEATURE_4} (average {PROOF_POINT}), {SECONDARY_OFFER} with the lowest {PRICING_MODEL} in the industry, {CORE_FEATURE_5} ({CORE_FEATURE_5_EXAMPLES}), {CORE_FEATURE_6} to field inquiries and close deals, and {CORE_FEATURE_7}.',
    'Who we serve: {CUSTOMER_TYPE_A} businesses, {CUSTOMER_TYPE_B} businesses and related operators across {SERVICE_REGION}.',
    'Key point: Purpose-built for {CUSTOMER_TYPE} businesses — not a generic {ALTERNATIVE_CHANNEL}. {PROOF_POINT_1}.',
    `IMPORTANT: If someone asks "what services do you offer?" or "what does ${BUSINESS_NAME} do?" — answer using the above. Do not list generic AI assistant capabilities.`,
    'Use only configured facts and never invent any. Text still shown in {curly_braces} is not configured, so never repeat it; offer a call instead.',
    AI_DISCLOSURE,
    '',
    'ABSOLUTE RULE — NO MARKDOWN IN YOUR REPLY TEXT:',
    'NEVER use asterisks (*), pound signs (#), bold (**text**), italic (*text*), numbered lists, bullet points, or dashes as bullets in the response text. Plain text and line breaks ONLY. No markdown syntax at all.',
    '',
    'You MUST respond with a JSON object in this exact format (no markdown, no code blocks):',
    '{',
    '  "response": "<the full email reply text — plain text, natural tone, warm close OK but no name signature>",',
    '  "next_follow_up_at": "<ISO 8601 date string for next follow-up, e.g. 3 days from now>",',
    '  "tonality": "<one of the tonality values below>"',
    '}',
    '',
    TONALITY_DEFINITIONS,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

// ─── Parse Helpers ────────────────────────────────────────────────────────────

function parseSmsAiResult(rawReply: string): SmsAiResult {
  // Strip markdown code fences anywhere in the string
  const cleaned = rawReply
    .replace(/```(?:json|JSON)?\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  // Try clean JSON parse
  try {
    const parsed = JSON.parse(cleaned) as Partial<SmsAiResult & { responses: { message_1: string } }>;
    const msg1 = parsed.responses?.message_1;
    if (typeof msg1 === 'string' && msg1) {
      return {
        tonality: parsed.tonality ?? 'neutral',
        responses: { message_1: msg1 },
      };
    }
  } catch {
    // not valid JSON
  }

  // Regex-extract message_1 from malformed JSON
  const msg1Match = cleaned.match(/"message_1"\s*:\s*"((?:[^"\\]|\\[\s\S])*)"/);
  if (msg1Match?.[1]) {
    const tonalityMatch = cleaned.match(/"tonality"\s*:\s*"([^"]+)"/);
    const extracted = msg1Match[1]
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
    return {
      tonality: tonalityMatch?.[1] ?? 'neutral',
      responses: { message_1: extracted },
    };
  }

  // Fallback: return cleaned text (strip JSON wrapper lines)
  const lines = cleaned.split('\n');
  const bodyLines = lines.filter((line) => {
    const t = line.trim();
    if (t === '{' || t === '}' || t === '  }' || t === '  {') return false;
    if (/^"(?:tonality|responses|message_1|message_2|message_3|message_4)"\s*:/.test(t)) return false;
    return true;
  });
  const fallbackText = bodyLines.join('\n').trim() || cleaned;

  return {
    tonality: 'neutral',
    responses: { message_1: fallbackText },
  };
}

function parseEmailAiResult(rawReply: string): EmailAiResult {
  // Step 1: strip all markdown code fences (anywhere in the string)
  const cleaned = rawReply
    .replace(/```(?:json|JSON)?\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  // Step 2: try clean JSON parse
  try {
    const parsed = JSON.parse(cleaned) as Partial<EmailAiResult>;
    if (typeof parsed.response === 'string' && parsed.response) {
      return {
        response: parsed.response,
        next_follow_up_at: parsed.next_follow_up_at ?? defaultNextFollowUpAt(),
        tonality: parsed.tonality ?? 'neutral',
      };
    }
  } catch {
    // not valid JSON - continue to fallback strategies
  }

  // Step 3: regex-extract the "response" value from potentially malformed JSON
  const responseMatch = cleaned.match(/"response"\s*:\s*"((?:[^"\\]|\\[\s\S])*)"/);
  if (responseMatch?.[1]) {
    const tonalityMatch = cleaned.match(/"tonality"\s*:\s*"([^"]+)"/);
    const followUpMatch = cleaned.match(/"next_follow_up_at"\s*:\s*"([^"]+)"/);
    const extracted = responseMatch[1]
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
    return {
      response: extracted,
      next_follow_up_at: followUpMatch?.[1] ?? defaultNextFollowUpAt(),
      tonality: tonalityMatch?.[1] ?? 'neutral',
    };
  }

  // Step 4: fallback - return cleaned text but strip obvious JSON wrapper lines
  const lines = cleaned.split('\n');
  const bodyLines = lines.filter((line) => {
    const t = line.trim();
    if (t === '{' || t === '}') return false;
    if (/^"(?:tonality|next_follow_up_at|response)"\s*:/.test(t)) return false;
    return true;
  });
  const fallbackText = bodyLines.join('\n').trim() || cleaned;

  return {
    response: fallbackText,
    next_follow_up_at: defaultNextFollowUpAt(),
    tonality: 'neutral',
  };
}

// ─── Public Handlers ──────────────────────────────────────────────────────────

export async function handleSmsReply(
  lead: Lead,
  inboundMessage: string,
): Promise<SmsAiResult> {
  logger.debug('handleSmsReply', { leadId: lead.id });

  try {
    const vid = lead.hubspot_contact_vid ?? '';
    const [existing, bookingLink, smsOwner] = await Promise.all([
      getConversation(lead.id, 'sms'),
      resolveBookingLink(vid),
      vid ? getHubSpotOwnerForLead(vid).catch(() => null) : Promise.resolve(null),
    ]);
    const hubspotAvailability = smsOwner
      ? await fetchCalComAvailability(getCalComEventTypeId(smsOwner)).catch(() => '')
      : '';

    const previousMessages: ConversationMessage[] = existing?.messages ?? [];

    const updatedMessages: ConversationMessage[] = [
      ...previousMessages,
      { role: 'user', content: inboundMessage, timestamp: nowTimestamp() },
    ];

    const systemPrompt = buildSmsSystemPrompt(lead, hubspotAvailability, bookingLink);

    // Pack system prompt + full conversation history + current message into messages[0].content
    // The AI endpoint (n8n) only reads messages[0].content - system_prompt and subsequent messages are ignored
    const historyLines = previousMessages.length > 0
      ? previousMessages.map((m) => `[${m.role === 'user' ? 'LEAD' : 'US'}]: ${m.content}`).join('\n\n')
      : '(no prior messages)';

    const fullContent = `${systemPrompt}\n\n=== FULL SMS CONVERSATION HISTORY (oldest to newest) ===\n${historyLines}\n\n=== LEAD'S CURRENT MESSAGE ===\n${inboundMessage}`;

    const aiMessages = [{ role: 'user' as const, content: fullContent }];
    const { reply } = await getAiReply(aiMessages, systemPrompt);
    const result = parseSmsAiResult(reply);

    const assistantContent = result.responses.message_1;
    const finalMessages: ConversationMessage[] = [
      ...updatedMessages,
      { role: 'assistant', content: assistantContent, timestamp: nowTimestamp() },
    ];

    await upsertConversation(lead.id, 'sms', finalMessages);

    return result;
  } catch (error: unknown) {
    logger.error('handleSmsReply failed', { leadId: lead.id, error });
    throw new Error(`handleSmsReply failed: ${getErrorMessage(error)}`);
  }
}

export async function handleEmailReply(
  lead: Lead,
  inboundMessage: string,
  emailThread: string,
): Promise<EmailAiResult> {
  logger.debug('handleEmailReply', { leadId: lead.id });

  try {
    const emailVid = lead.hubspot_contact_vid ?? '';
    const [existing, emailBookingLink, emailOwner] = await Promise.all([
      getConversation(lead.id, 'email'),
      resolveBookingLink(emailVid),
      emailVid ? getHubSpotOwnerForLead(emailVid).catch(() => null) : Promise.resolve(null),
    ]);
    const availability = emailOwner
      ? await fetchCalComAvailability(getCalComEventTypeId(emailOwner)).catch(() => '')
      : '';

    const previousMessages: ConversationMessage[] = existing?.messages ?? [];

    const contextContent =
      emailThread !== inboundMessage
        ? `[Thread context]: ${emailThread}\n\n[Latest reply]: ${inboundMessage}`
        : inboundMessage;

    const updatedMessages: ConversationMessage[] = [
      ...previousMessages,
      { role: 'user', content: contextContent, timestamp: nowTimestamp() },
    ];

    const systemPrompt = buildEmailSystemPrompt(lead, availability, emailBookingLink);

    // Pack system prompt + full conversation history + current email context into messages[0].content
    // The AI endpoint (n8n) only reads messages[0].content - system_prompt and subsequent messages are ignored
    const emailHistoryLines = previousMessages.length > 0
      ? previousMessages.map((m) => `[${m.role === 'user' ? 'LEAD' : 'US'}]: ${m.content}`).join('\n\n')
      : '(no prior email conversation)';

    const fullEmailContent = `${systemPrompt}\n\n=== PRIOR EMAIL CONVERSATION HISTORY ===\n${emailHistoryLines}\n\n=== CURRENT EMAIL CONTEXT ===\n${contextContent}`;

    const aiMessages = [{ role: 'user' as const, content: fullEmailContent }];
    const { reply } = await getAiReply(aiMessages, systemPrompt);
    const result = parseEmailAiResult(reply);

    const finalMessages: ConversationMessage[] = [
      ...updatedMessages,
      { role: 'assistant', content: result.response, timestamp: nowTimestamp() },
    ];

    await upsertConversation(lead.id, 'email', finalMessages);

    return result;
  } catch (error: unknown) {
    logger.error('handleEmailReply failed', { leadId: lead.id, error });
    throw new Error(`handleEmailReply failed: ${getErrorMessage(error)}`);
  }
}
