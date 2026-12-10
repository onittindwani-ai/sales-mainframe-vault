import axios from 'axios';
import { logger } from './logger';
import { BUSINESS_NAME } from '../config/business';

const ERROR_WEBHOOK_URL = process.env.ERROR_WEBHOOK_URL!;
const ERROR_EMAIL_TO = process.env.ERROR_EMAIL_TO!;
const SLACK_WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;
const ERROR_EMAIL_FROM = process.env.ERROR_EMAIL_FROM || 'noreply@example.com';
const ALERT_SUBJECT_PREFIX = process.env.ALERT_SUBJECT_PREFIX || 'MQL Outreach';

export interface MqlError {
  type: string;
  leadId?: string;
  action?: string;
  error: unknown;
  env?: string;
}

export async function notifyError(params: MqlError): Promise<void> {
  const { type, leadId, action, error, env = process.env.NODE_ENV } = params;

  const subject = leadId
    ? `${ALERT_SUBJECT_PREFIX} - ${type} - lead_id: ${leadId}`
    : `${ALERT_SUBJECT_PREFIX} - ${type}`;

  const errorMessage =
    error instanceof Error ? error.message : String(error);
  const stack =
    error instanceof Error ? error.stack : undefined;

  const timestamp = new Date().toISOString();

  const lines = [
    `Type: ${type}`,
    leadId ? `Lead ID: ${leadId}` : null,
    action ? `Action: ${action}` : null,
    `Error: ${errorMessage}`,
    stack ? `Stack:\n${stack}` : null,
    `Timestamp: ${timestamp}`,
    `Env: ${env}`,
  ].filter(Boolean) as string[];

  const text = lines.join('\n');

  const htmlRows = lines
    .map((line) => {
      if (line.startsWith('Stack:')) {
        const stackBody = line.replace('Stack:\n', '');
        return `<tr><td style="padding:6px 0;color:#374151;font-size:14px;font-weight:600;vertical-align:top;">Stack</td><td style="padding:6px 0 6px 16px;color:#6b7280;font-size:13px;white-space:pre-wrap;word-break:break-all;">${stackBody}</td></tr>`;
      }
      const [key, ...rest] = line.split(': ');
      return `<tr><td style="padding:6px 0;color:#374151;font-size:14px;font-weight:600;vertical-align:top;">${key}</td><td style="padding:6px 0 6px 16px;color:#6b7280;font-size:14px;word-break:break-all;">${rest.join(': ')}</td></tr>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;line-height:1.6;color:#333;max-width:600px;margin:0 auto;padding:20px;">
  <div style="background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:30px;">
    <h1 style="color:#111827;font-size:22px;font-weight:600;margin-top:0;margin-bottom:8px;">🚨 MQL Error Alert</h1>
    <p style="color:#6b7280;font-size:14px;margin-top:0;margin-bottom:24px;">${subject}</p>
    <table style="width:100%;border-collapse:collapse;">
      ${htmlRows}
    </table>
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:30px 0;">
    <p style="color:#9ca3af;font-size:12px;margin-bottom:0;">
      ${BUSINESS_NAME} MQL System<br>
      ${timestamp}
    </p>
  </div>
</body>
</html>`;

  const body = {
    to: ERROR_EMAIL_TO,
    from: ERROR_EMAIL_FROM,
    subject,
    text,
    html,
  };

  const emailPromise = axios
    .post(ERROR_WEBHOOK_URL, body, { timeout: 5000 })
    .catch((notifyErr: unknown) => {
      logger.error('Failed to send error email notification', { notifyErr });
    });

  const slackPromise = SLACK_WEBHOOK_URL
    ? axios
        .post(
          SLACK_WEBHOOK_URL,
          {
            blocks: [
              {
                type: 'header',
                text: { type: 'plain_text', text: '🚨 MQL Error Alert', emoji: true },
              },
              {
                type: 'section',
                fields: [
                  { type: 'mrkdwn', text: `*Type:*\n${type}` },
                  { type: 'mrkdwn', text: `*Lead ID:*\n${leadId ?? '-'}` },
                  { type: 'mrkdwn', text: `*Action:*\n${action ?? '-'}` },
                  { type: 'mrkdwn', text: `*Env:*\n${env}` },
                ],
              },
              {
                type: 'section',
                text: {
                  type: 'mrkdwn',
                  text: `*Error:*\n\`\`\`${errorMessage.slice(0, 2800)}\`\`\``,
                },
              },
              {
                type: 'context',
                elements: [{ type: 'mrkdwn', text: `${BUSINESS_NAME} MQL • ${timestamp}` }],
              },
            ],
          },
          { timeout: 5000 },
        )
        .catch((slackErr: unknown) => {
          logger.error('Failed to send Slack error notification', { slackErr });
        })
    : Promise.resolve();

  await Promise.all([emailPromise, slackPromise]);
}

export function buildErrorHandler(
  type: string,
  leadId?: string,
  action?: string,
) {
  return async (error: unknown): Promise<void> => {
    logger.error(`${type}`, { leadId, action, error });
    await notifyError({ type, leadId, action, error });
  };
}
