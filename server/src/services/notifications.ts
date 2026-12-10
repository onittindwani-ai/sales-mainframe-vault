import axios from 'axios';
import { logger } from '../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function sendNotification(
  subject: string,
  body: string,
): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl) {
    logger.warn('ERROR_WEBHOOK_URL not configured - notification not sent', { subject });
    return;
  }

  try {
    await axios.post(
      webhookUrl,
      { subject, body },
      { timeout: 5000 },
    );
    logger.debug('sendNotification sent', { subject });
  } catch (error: unknown) {
    logger.error('sendNotification failed', { subject, error });
  }
}

export async function sendErrorNotification(
  type: string,
  leadId?: string,
  error?: unknown,
): Promise<void> {
  const subject = leadId
    ? `Lead Server - ${type} - lead_id: ${leadId}`
    : `Lead Server - ${type}`;

  const errorMessage = error !== undefined ? getErrorMessage(error) : 'Unknown error';
  const stack = error instanceof Error ? error.stack : undefined;

  const bodyLines: string[] = [
    `Type: ${type}`,
    ...(leadId ? [`Lead ID: ${leadId}`] : []),
    `Error: ${errorMessage}`,
    ...(stack ? [`Stack:\n${stack}`] : []),
    `Timestamp: ${new Date().toISOString()}`,
    `Env: ${process.env.NODE_ENV ?? 'unknown'}`,
  ];

  await sendNotification(subject, bodyLines.join('\n'));
}
