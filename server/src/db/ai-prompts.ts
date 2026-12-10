import { supabase } from './client';
import { logger } from '../utils/logger';

export type AiPromptType = 'email_sequence' | 'sms_sequence';

export interface AiPromptRow {
  type: string;
  description: string;
  prompt_template: string;
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getAiPrompt(type: AiPromptType): Promise<string> {
  logger.debug('getAiPrompt', { type });
  const { data, error } = await supabase.rpc('mql_get_ai_prompt', { p_type: type });
  if (error) {
    logger.error('getAiPrompt failed', { type, error });
    throw new Error(getErrorMessage(error));
  }
  return (data as string) ?? '';
}

export async function updateAiPrompt(type: AiPromptType, template: string): Promise<void> {
  logger.debug('updateAiPrompt', { type });
  const { error } = await supabase.rpc('mql_update_ai_prompt', {
    p_type: type,
    p_prompt_template: template,
  });
  if (error) {
    logger.error('updateAiPrompt failed', { type, error });
    throw new Error(getErrorMessage(error));
  }
}

export async function getAllAiPrompts(): Promise<AiPromptRow[]> {
  logger.debug('getAllAiPrompts');
  const { data, error } = await supabase
    .from('mql_ai_prompts')
    .select('type, description, prompt_template, updated_at')
    .order('type');
  if (error) {
    logger.error('getAllAiPrompts failed', { error });
    throw new Error(getErrorMessage(error));
  }
  return (data as AiPromptRow[]) ?? [];
}
