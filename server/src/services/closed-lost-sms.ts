import axios, { AxiosError } from 'axios';
import { insertClosedLostLog } from '../db/closed-lost-logs';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { assertSystemActive } from '../utils/system-guard';

// ── Telnyx Long Code rate limit: 2 messages per minute per number ─────────────
const WINDOW_MS           = 60_000;
const MAX_PER_WIN         = 2;
const QUEUE_TIMER_BUFFER  = 100;

// ── Isolated rate-limit state for closed-lost SMS number ──────────────────────

interface QueuedSms {
  to: string;
  message: string;
  resolve: (r: ClosedLostSmsResult) => void;
  reject: (e: Error) => void;
  enqueuedAt: number;
}

const _sentTimestamps: number[] = [];
const _queue: QueuedSms[]       = [];
let _processingTimer: ReturnType<typeof setTimeout> | null = null;
let _queueRunning = false;

function getAvailableSlots(): number {
  const cutoff = Date.now() - WINDOW_MS;
  while (_sentTimestamps.length > 0 && (_sentTimestamps[0] as number) < cutoff) {
    _sentTimestamps.shift();
  }
  return MAX_PER_WIN - _sentTimestamps.length;
}

function msUntilNextSlot(): number {
  if (_sentTimestamps.length < MAX_PER_WIN) return 0;
  return Math.max(0, (_sentTimestamps[0] as number) + WINDOW_MS - Date.now()) + QUEUE_TIMER_BUFFER;
}

function scheduleQueueProcessing(): void {
  if (_queueRunning || _processingTimer !== null) return;
  const delay = msUntilNextSlot();
  _processingTimer = setTimeout(() => {
    _processingTimer = null;
    void processQueue();
  }, delay);
}

async function processQueue(): Promise<void> {
  if (_queueRunning) return;
  _queueRunning = true;
  try {
    while (_queue.length > 0) {
      if (getAvailableSlots() === 0) {
        scheduleQueueProcessing();
        return;
      }
      const job = _queue.shift()!;
      _sentTimestamps.push(Date.now());
      try {
        const result = await rawSendClosedLostSms(job.to, job.message);
        job.resolve(result);
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  } finally {
    _queueRunning = false;
    if (_queue.length > 0 && _processingTimer === null) {
      scheduleQueueProcessing();
    }
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ClosedLostSmsResult {
  messageId: string;
  telnyxMessageId: string;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TELNYX_PAYMENT_ERROR_CODES = new Set(['10011', '10012', '10013', '40002']);

interface TelnyxApiError {
  code?: string;
  title?: string;
  detail?: string;
}

function parseTelnyxErrors(err: unknown): TelnyxApiError[] {
  if (!(err instanceof AxiosError)) return [];
  const data = err.response?.data as Record<string, unknown> | undefined;
  const errors = data?.['errors'];
  if (Array.isArray(errors)) return errors as TelnyxApiError[];
  return [];
}

// ── Raw send ──────────────────────────────────────────────────────────────────

async function rawSendClosedLostSms(to: string, message: string): Promise<ClosedLostSmsResult> {
  const apiKey             = process.env.TELNYX_API_KEY;
  const fromNumber         = process.env.CLOSED_LOST_TELNYX_FROM_NUMBER;
  const messagingProfileId = process.env.CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID;

  if (!apiKey || !fromNumber || !messagingProfileId) {
    throw new Error(
      'Missing env vars: TELNYX_API_KEY, CLOSED_LOST_TELNYX_FROM_NUMBER, CLOSED_LOST_TELNYX_MESSAGING_PROFILE_ID',
    );
  }

  logger.debug('rawSendClosedLostSms', { to });

  const requestBody = {
    to,
    from:                  fromNumber,
    text:                  message,
    messaging_profile_id:  messagingProfileId,
  };

  assertSystemActive('closed-lost-sms:sendClosedLostSms');
  try {
    const response = await axios.post(
      'https://api.telnyx.com/v2/messages',
      requestBody,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    const data      = response.data as Record<string, Record<string, unknown>>;
    const messageId = (data['data']?.['id'] as string) ?? '';

    logger.info('rawSendClosedLostSms: sent', { to, messageId });
    return { messageId, telnyxMessageId: messageId };

  } catch (error: unknown) {
    logger.error('rawSendClosedLostSms failed', { to, error: getErrorMessage(error) });

    const telnyxErrors  = parseTelnyxErrors(error);
    const httpStatus    = error instanceof AxiosError ? error.response?.status : undefined;

    const isPaymentError =
      httpStatus === 402 ||
      telnyxErrors.some((e) => TELNYX_PAYMENT_ERROR_CODES.has(e.code ?? '')) ||
      telnyxErrors.some((e) =>
        /payment|billing|insufficient|suspended|account/i.test(
          `${e.title ?? ''} ${e.detail ?? ''}`,
        ),
      );

    if (isPaymentError) {
      const detail = telnyxErrors.map((e) => `[${e.code}] ${e.title}: ${e.detail}`).join('; ');
      await notifyError({
        type: 'ClosedLostSmsTelnyxPaymentError',
        leadId: to,
        error: new Error(
          `Closed Lost SMS Telnyx payment/account error (HTTP ${httpStatus ?? 'unknown'}) - ` +
            `SMS to ${to} failed. Detail: ${detail || getErrorMessage(error)}`,
        ),
      });
    }

    throw new Error(`sendClosedLostSms failed: ${getErrorMessage(error)}`);
  }
}

// ── Public send (with rate limiting) ─────────────────────────────────────────

export interface ClosedLostLeadForSms {
  id: string;
  phone: string | null;
  email: string | null;
  contact_name: string | null;
  company_name: string | null;
}

export async function sendClosedLostSms(
  lead: ClosedLostLeadForSms,
  body: string,
  stepKey: string,
): Promise<ClosedLostSmsResult> {
  if (!lead.phone) {
    throw new Error(`sendClosedLostSms: lead has no phone - leadId=${lead.id}`);
  }

  let result: ClosedLostSmsResult;

  if (getAvailableSlots() > 0) {
    _sentTimestamps.push(Date.now());
    result = await rawSendClosedLostSms(lead.phone, body);
  } else {
    logger.info('sendClosedLostSms: rate limited, queuing', {
      leadId: lead.id, queueSize: _queue.length + 1,
    });
    result = await new Promise<ClosedLostSmsResult>((resolve, reject) => {
      _queue.push({ to: lead.phone!, message: body, resolve, reject, enqueuedAt: Date.now() });
      scheduleQueueProcessing();
    });
  }

  // Log to closed_lost_outreach_logs
  await insertClosedLostLog({
    lead_id:  lead.id,
    step_key: stepKey,
    channel:  'sms',
    status:   'sent',
    metadata: { messageId: result.messageId, phone: lead.phone, bodyPreview: body.slice(0, 80) },
  });

  return result;
}
