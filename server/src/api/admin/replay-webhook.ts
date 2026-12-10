import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import axios from 'axios';
import { logger } from '../../utils/logger';
import { isSafeFileId } from '../../utils/auth';

const BODIES_DIR = path.join(process.cwd(), 'webhook-bodies');

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * GET /api/replay-webhook/list
 * Lists all stored webhook bodies available for replay.
 */
export function listReplayBodies(_req: Request, res: Response): void {
  try {
    fs.mkdirSync(BODIES_DIR, { recursive: true });
    const files = fs.readdirSync(BODIES_DIR).filter(f => f.endsWith('.json'));
    const entries = files.map(f => {
      const callId = f.replace('.json', '');
      try {
        const stat = fs.statSync(path.join(BODIES_DIR, f));
        return { callId, savedAt: stat.mtime.toISOString(), bytes: stat.size };
      } catch {
        return { callId, savedAt: null, bytes: null };
      }
    });
    res.json({ success: true, count: entries.length, bodies: entries });
  } catch (err) {
    res.json({ success: true, count: 0, bodies: [], error: getErrorMessage(err) });
  }
}

/**
 * POST /api/replay-webhook/:callId
 * Replays a stored webhook body by callId.
 * Reads the saved JSON from disk and POSTs it to our own /webhooks/ultravox endpoint.
 */
export async function replayWebhookByCallId(req: Request, res: Response): Promise<void> {
  const { callId } = req.params as { callId: string };
  if (!isSafeFileId(callId)) {
    res.status(400).json({ success: false, error: 'Invalid callId' });
    return;
  }
  const bodyPath = path.join(BODIES_DIR, `${callId}.json`);

  if (!fs.existsSync(bodyPath)) {
    res.status(404).json({
      success: false,
      error: `No stored body found for callId: ${callId}`,
      hint: 'Bodies are stored for each call.ended webhook the server receives.',
    });
    return;
  }

  try {
    const rawBody = fs.readFileSync(bodyPath, 'utf8');
    const body = JSON.parse(rawBody) as Record<string, unknown>;
    const port = process.env.PORT ?? '3001';
    const targetUrl = `http://localhost:${port}/webhooks/ultravox`;

    logger.info('replay-webhook: replaying stored body', { callId, targetUrl, bytes: rawBody.length });

    const response = await axios.post(targetUrl, body, {
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': process.env.WEBHOOK_SECRET ?? '' },
      timeout: 60000,
    });

    logger.info('replay-webhook: replay request sent', { callId, webhookStatus: response.status });
    res.json({ success: true, callId, webhookStatus: response.status, message: 'Webhook replayed - check server logs for processing output' });
  } catch (err) {
    const msg = getErrorMessage(err);
    logger.error('replay-webhook: replayWebhookByCallId failed', { callId, error: msg });
    res.status(500).json({ success: false, error: msg });
  }
}

/**
 * POST /api/replay-webhook
 * Accepts a full webhook body (JSON) and forwards it to /webhooks/ultravox.
 * Use this to replay a call.ended event with a custom or manually constructed body.
 */
export async function replayWebhookFromBody(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;

  if (!body || typeof body !== 'object' || !body['event']) {
    res.status(400).json({
      success: false,
      error: 'Request body must be a valid Ultravox webhook payload with an "event" field',
    });
    return;
  }

  const callId = (body['call'] as Record<string, unknown> | undefined)?.['callId'] as string ?? 'unknown';

  try {
    const port = process.env.PORT ?? '3001';
    const targetUrl = `http://localhost:${port}/webhooks/ultravox`;

    logger.info('replay-webhook: forwarding body to webhook handler', {
      event: body['event'],
      callId,
      targetUrl,
    });

    const response = await axios.post(targetUrl, body, {
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': process.env.WEBHOOK_SECRET ?? '' },
      timeout: 60000,
    });

    logger.info('replay-webhook: forward request sent', { callId, webhookStatus: response.status });
    res.json({ success: true, callId, webhookStatus: response.status, message: 'Webhook forwarded - check server logs for processing output' });
  } catch (err) {
    const msg = getErrorMessage(err);
    logger.error('replay-webhook: replayWebhookFromBody failed', { callId, error: msg });
    res.status(500).json({ success: false, error: msg });
  }
}
