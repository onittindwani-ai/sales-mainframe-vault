import axios from 'axios';
import { logger } from '../utils/logger';

export interface AiMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface AiResult {
  reply: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getAiReply(
  messages: AiMessage[],
  systemPrompt?: string,
): Promise<AiResult> {
  const serverUrl = process.env.AI_SERVER_URL;
  const serverToken = process.env.AI_SERVER_TOKEN;

  if (!serverUrl || !serverToken) {
    throw new Error('Missing AI env vars: AI_SERVER_URL, AI_SERVER_TOKEN');
  }

  logger.debug('getAiReply', { messageCount: messages.length });

  try {
    const response = await axios.post(
      serverUrl,
      {
        messages,
        system_prompt: systemPrompt ?? '',
      },
      {
        headers: { Authorization: `Bearer ${serverToken}` },
        timeout: 30000,
      },
    );

    const raw = response.data;

    // Format 1: direct { reply, content, or message }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const d = raw as Record<string, unknown>;
      const direct = (d['reply'] ?? d['content'] ?? d['message']) as string | undefined;
      if (direct) return { reply: direct };
    }

    // Format 2: Gemini array wrapper - [{ success, data: { candidates: [{ content: { parts: [{ text }] } }] } }]
    if (Array.isArray(raw) && raw.length > 0) {
      const first = raw[0] as Record<string, unknown>;
      // Try direct fields first
      const direct = (first['reply'] ?? first['content'] ?? first['message']) as string | undefined;
      if (direct) return { reply: direct };
      // Try Gemini nested structure
      const geminiData = first['data'] as Record<string, unknown> | undefined;
      const candidates = geminiData?.['candidates'] as Array<Record<string, unknown>> | undefined;
      const text = candidates?.[0]?.['content'] as Record<string, unknown> | undefined;
      const parts = text?.['parts'] as Array<Record<string, unknown>> | undefined;
      const geminiText = parts?.[0]?.['text'] as string | undefined;
      if (geminiText) return { reply: geminiText };
    }

    return { reply: '' };
  } catch (error: unknown) {
    logger.error('getAiReply failed', { error });
    throw new Error(`getAiReply failed: ${getErrorMessage(error)}`);
  }
}
