import { Request, Response } from 'express';
import { getAllAiPrompts, updateAiPrompt, AiPromptType } from '../../db/ai-prompts';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getPromptTemplates(req: Request, res: Response): Promise<void> {
  try {
    const data = await getAllAiPrompts();
    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getPromptTemplates failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function updatePromptTemplate(req: Request, res: Response): Promise<void> {
  const { type } = req.params as { type: string };
  const { prompt_template } = req.body as { prompt_template?: string };

  if (type !== 'email_sequence' && type !== 'sms_sequence') {
    res.status(400).json({ success: false, error: 'Invalid type. Must be email_sequence or sms_sequence.' });
    return;
  }

  if (!prompt_template || typeof prompt_template !== 'string') {
    res.status(400).json({ success: false, error: 'prompt_template is required and must be a string.' });
    return;
  }

  try {
    await updateAiPrompt(type as AiPromptType, prompt_template);
    res.json({ success: true });
  } catch (error: unknown) {
    logger.error('updatePromptTemplate failed', { type, error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
