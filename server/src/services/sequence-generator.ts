import type { Lead } from '../db/leads';
import { getAiPrompt } from '../db/ai-prompts';
import { upsertGeneratedSequence } from '../db/generated-sequences';
import { gatherLeadContext, LeadTemplateContext } from './hubspot-context';
import { getAiReply } from './ai';
import { logger } from '../utils/logger';
import { AI_DISCLOSURE } from '../config/business';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function fillPromptTemplate(template: string, ctx: LeadTemplateContext): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = (ctx as unknown as Record<string, string>)[key];
    return val !== undefined ? val : '';
  });
}

export interface EmailSequenceResult {
  email1Subject: string;
  email1Body: string;
  email2Subject: string;
  email2Body: string;
  email3Subject: string;
  email3Body: string;
  email4Subject?: string;
  email4Body?: string;
}

export interface SmsSequenceResult {
  sms1: string;
  sms2: string;
  sms3: string;
  sms4: string;
  sms5: string;
  sms6: string;
  sms7: string;
}

export async function generateEmailSequence(lead: Lead): Promise<EmailSequenceResult> {
  logger.info('generateEmailSequence: starting', { leadId: lead.id });

  const [ctx, promptTemplate] = await Promise.all([
    gatherLeadContext(lead),
    getAiPrompt('email_sequence'),
  ]);

  const filledPrompt = fillPromptTemplate(promptTemplate, ctx);
  const aiResult = await getAiReply([{ role: 'user', content: `${filledPrompt}\n\n${AI_DISCLOSURE}` }]);

  let parsed: Record<string, unknown>;
  try {
    const cleaned = aiResult.reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch (err) {
    logger.error('generateEmailSequence: JSON parse failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
      raw: aiResult.reply.slice(0, 200),
    });
    throw new Error(`generateEmailSequence: invalid JSON from AI: ${getErrorMessage(err)}`);
  }

  const seq = parsed['sequence'] as Record<string, Record<string, string>> | undefined;
  const email1 = seq?.['email_1'] ?? {};
  const email2 = seq?.['email_2'] ?? {};
  const email3 = seq?.['email_3'] ?? {};
  const email4 = seq?.['email_4'] ?? {};

  const result: EmailSequenceResult = {
    email1Subject: email1['subject'] ?? '',
    email1Body: email1['body'] ?? '',
    email2Subject: email2['subject'] ?? '',
    email2Body: email2['body'] ?? '',
    email3Subject: email3['subject'] ?? '',
    email3Body: email3['body'] ?? '',
    email4Subject: email4['subject'] ?? '',
    email4Body: email4['body'] ?? '',
  };

  await upsertGeneratedSequence(lead.id, {
    email1_subject: result.email1Subject,
    email1_body: result.email1Body,
    email2_subject: result.email2Subject,
    email2_body: result.email2Body,
    email3_subject: result.email3Subject,
    email3_body: result.email3Body,
    email4_subject: result.email4Subject,
    email4_body: result.email4Body,
    email_generation_status: 'generated',
  });

  logger.info('generateEmailSequence: done', { leadId: lead.id });
  return result;
}

export async function generateSmsSequence(lead: Lead): Promise<SmsSequenceResult> {
  logger.info('generateSmsSequence: starting', { leadId: lead.id });

  const [ctx, promptTemplate] = await Promise.all([
    gatherLeadContext(lead),
    getAiPrompt('sms_sequence'),
  ]);

  const filledPrompt = fillPromptTemplate(promptTemplate, ctx);
  const aiResult = await getAiReply([{ role: 'user', content: `${filledPrompt}\n\n${AI_DISCLOSURE}` }]);

  let parsed: Record<string, unknown>;
  try {
    const cleaned = aiResult.reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch (err) {
    logger.error('generateSmsSequence: JSON parse failed', {
      leadId: lead.id,
      error: getErrorMessage(err),
      raw: aiResult.reply.slice(0, 200),
    });
    throw new Error(`generateSmsSequence: invalid JSON from AI: ${getErrorMessage(err)}`);
  }

  const seq = parsed['sequence'] as Record<string, Record<string, string>> | undefined;

  const result: SmsSequenceResult = {
    sms1: seq?.['sms_1']?.['body'] ?? '',
    sms2: seq?.['sms_2']?.['body'] ?? '',
    sms3: seq?.['sms_3']?.['body'] ?? '',
    sms4: seq?.['sms_4']?.['body'] ?? '',
    sms5: seq?.['sms_5']?.['body'] ?? '',
    sms6: seq?.['sms_6']?.['body'] ?? '',
    sms7: seq?.['sms_7']?.['body'] ?? '',
  };

  await upsertGeneratedSequence(lead.id, {
    sms_1: result.sms1,
    sms_2: result.sms2,
    sms_3: result.sms3,
    sms_4: result.sms4,
    sms_5: result.sms5,
    sms_6: result.sms6,
    sms_7: result.sms7,
    sms_generation_status: 'generated',
  });

  logger.info('generateSmsSequence: done', { leadId: lead.id });
  return result;
}
