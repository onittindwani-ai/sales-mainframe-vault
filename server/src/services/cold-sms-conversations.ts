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

export interface ColdSmsAiResult {
  tonality: string;
  responses: {
    message_1: string;
  };
}

// ─── Tonality definitions ─────────────────────────────────────────────────────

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

// ─── System Prompt ────────────────────────────────────────────────────────────

function buildColdSmsSystemPrompt(
  contactName: string | null,
  companyName: string | null,
  hubspotAvailability: string,
  bookingLink: string,
): string {
  const availabilityText = hubspotAvailability;
  return [
    `You are ${REP_NAME}, a relationship manager at ${BUSINESS_NAME} — a {PRODUCT_CATEGORY} built specifically for {CUSTOMER_TYPE} businesses.`,
    `You work only for ${BUSINESS_NAME}. Never mention any other company name.`,
    'You speak casually and warmly, like a knowledgeable friend who knows {INDUSTRY} well.',
    `Your goal is to book a quick 15-minute call with this prospect to walk them through how ${BUSINESS_NAME} can help them get {VALUE_PROPOSITION}.`,
    `Lead: ${contactName ?? 'there'}, Company: ${companyName ?? 'Unknown'}.`,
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
    '    "message_1": "<your complete SMS reply in plain text — natural tone, no sign-off, no name at the end>"',
    '  }',
    '}',
    '',
    TONALITY_DEFINITIONS,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

// ─── Parse Helper ─────────────────────────────────────────────────────────────

function parseColdSmsAiResult(rawReply: string): ColdSmsAiResult {
  const cleaned = rawReply
    .replace(/```(?:json|JSON)?\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned) as Partial<
      ColdSmsAiResult & { responses: { message_1: string } }
    >;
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

  const lines = cleaned.split('\n');
  const bodyLines = lines.filter((line) => {
    const t = line.trim();
    if (t === '{' || t === '}' || t === '  }' || t === '  {') return false;
    if (/^"(?:tonality|responses|message_1)"\s*:/.test(t)) return false;
    return true;
  });
  const fallbackText = bodyLines.join('\n').trim() || cleaned;

  return {
    tonality: 'neutral',
    responses: { message_1: fallbackText },
  };
}

// ─── Public Handler ───────────────────────────────────────────────────────────

export interface ColdLeadContext {
  leadId: string;
  contactName: string | null;
  companyName: string | null;
  email: string | null;
  hubspotVid?: string | null;
  conversationHistory: string;
}

export async function handleColdSmsReply(
  ctx: ColdLeadContext,
  inboundMessage: string,
): Promise<ColdSmsAiResult> {
  logger.debug('handleColdSmsReply', { leadId: ctx.leadId });

  try {
    const vid = ctx.hubspotVid ?? '';
    const [bookingLink, coldOwner] = await Promise.all([
      resolveBookingLink(vid),
      vid ? getHubSpotOwnerForLead(vid).catch(() => null) : Promise.resolve(null),
    ]);
    const hubspotAvailability = coldOwner
      ? await fetchCalComAvailability(getCalComEventTypeId(coldOwner)).catch(() => '')
      : '';

    const systemPrompt = buildColdSmsSystemPrompt(
      ctx.contactName,
      ctx.companyName,
      hubspotAvailability,
      bookingLink,
    );

    // Pack system prompt + conversation history + new message into messages[0].content
    // The AI endpoint (n8n) only reads messages[0].content - system_prompt and subsequent messages are ignored
    const conversationContext =
      ctx.conversationHistory
        ? `Previous conversation:\n${ctx.conversationHistory}\n\nLead just replied: ${inboundMessage}`
        : inboundMessage;

    const fullContent = `${systemPrompt}\n\n=== CONVERSATION CONTEXT ===\n${conversationContext}`;

    const aiMessages = [{ role: 'user' as const, content: fullContent }];
    const { reply } = await getAiReply(aiMessages, systemPrompt);
    return parseColdSmsAiResult(reply);
  } catch (error: unknown) {
    logger.error('handleColdSmsReply failed', { leadId: ctx.leadId, error });
    throw new Error(`handleColdSmsReply failed: ${getErrorMessage(error)}`);
  }
}
