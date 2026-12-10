import axios, { AxiosError } from 'axios';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { coldLog } from '../utils/cold-leads-logger';
import { assertSystemActive } from '../utils/system-guard';

// ── Telnyx Long Code rate limit: 2 messages per minute per number ─────────────
const WINDOW_MS = 60_000;
const MAX_PER_WIN = 2;
const QUEUE_TIMER_BUFFER_MS = 100;

// ── Isolated rate-limit state (completely separate from src/services/sms.ts) ──
// This module uses the Cold SMS Telnyx number (COLD_SMS_TELNYX_FROM_NUMBER).
// Never shares state with the MQL sms.ts module.

interface QueuedColdSms {
  to: string;
  message: string;
  resolve: (result: ColdSmsResult) => void;
  reject: (err: Error) => void;
  enqueuedAt: number;
}

const _sentTimestamps: number[] = [];
const _queue: QueuedColdSms[] = [];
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
  return (
    Math.max(0, (_sentTimestamps[0] as number) + WINDOW_MS - Date.now()) +
    QUEUE_TIMER_BUFFER_MS
  );
}

function scheduleQueueProcessing(): void {
  if (_queueRunning) return;
  if (_processingTimer !== null) return;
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
      const slots = getAvailableSlots();
      if (slots === 0) {
        const delay = msUntilNextSlot();
        logger.info('coldSmsQueue: rate limited, will retry', {
          queueSize: _queue.length,
          retryInMs: delay,
        });
        scheduleQueueProcessing();
        return;
      }

      const job = _queue.shift()!;
      _sentTimestamps.push(Date.now());

      try {
        const result = await rawSendColdSms(job.to, job.message);
        logger.info('coldSmsQueue: sent queued message', {
          to: job.to,
          queuedAgoMs: Date.now() - job.enqueuedAt,
        });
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

export interface ColdSmsResult {
  messageId: string;
  telnyxMessageId: string;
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

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Raw Telnyx API call using COLD SMS number - no rate-limit logic. */
async function rawSendColdSms(to: string, message: string): Promise<ColdSmsResult> {
  const apiKey = process.env.TELNYX_API_KEY;
  const fromNumber = process.env.COLD_SMS_TELNYX_FROM_NUMBER;
  const messagingProfileId = process.env.COLD_SMS_TELNYX_MESSAGING_PROFILE_ID;

  if (!apiKey || !fromNumber || !messagingProfileId) {
    throw new Error(
      'Missing env vars: TELNYX_API_KEY, COLD_SMS_TELNYX_FROM_NUMBER, COLD_SMS_TELNYX_MESSAGING_PROFILE_ID',
    );
  }

  logger.debug('rawSendColdSms', { to });

  const requestBody = {
    to,
    from: fromNumber,
    text: message,
    messaging_profile_id: messagingProfileId,
  };

  coldLog({
    leadEmail: null,
    eventType: 'sms_outbound_attempt',
    channel: 'sms',
    direction: 'outbound',
    messageText: message,
    httpMethod: 'POST',
    httpEndpoint: 'https://api.telnyx.com/v2/messages',
    httpRequestBody: requestBody,
    metadata: { to },
  });

  assertSystemActive('cold-sms:sendColdSms');
  try {
    const response = await axios.post(
      'https://api.telnyx.com/v2/messages',
      requestBody,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    const data = response.data as Record<string, Record<string, unknown>>;
    const messageId = (data['data']?.['id'] as string) ?? '';

    coldLog({
      leadEmail: null,
      eventType: 'sms_outbound_sent',
      channel: 'sms',
      direction: 'outbound',
      status: 'success',
      messageText: message,
      httpMethod: 'POST',
      httpEndpoint: 'https://api.telnyx.com/v2/messages',
      httpResponseStatus: response.status,
      httpResponseBody: data,
      metadata: { to, telnyxMessageId: messageId },
    });

    return { messageId, telnyxMessageId: messageId };
  } catch (error: unknown) {
    logger.error('rawSendColdSms failed', { to, error });

    const telnyxErrors = parseTelnyxErrors(error);
    const httpStatus = error instanceof AxiosError ? error.response?.status : undefined;

    const isPaymentError =
      httpStatus === 402 ||
      telnyxErrors.some((e) => TELNYX_PAYMENT_ERROR_CODES.has(e.code ?? '')) ||
      telnyxErrors.some((e) =>
        /payment|billing|insufficient|suspended|account/i.test(
          `${e.title ?? ''} ${e.detail ?? ''}`,
        ),
      );

    const httpStatus2 = error instanceof AxiosError ? error.response?.status : undefined;
    const responseData = error instanceof AxiosError ? error.response?.data : undefined;

    coldLog({
      leadEmail: null,
      eventType: 'sms_outbound_failed',
      channel: 'sms',
      direction: 'outbound',
      status: 'failed',
      messageText: message,
      httpMethod: 'POST',
      httpEndpoint: 'https://api.telnyx.com/v2/messages',
      httpResponseStatus: httpStatus2 ?? null,
      httpResponseBody: responseData as Record<string, unknown> | undefined,
      errorMessage: getErrorMessage(error),
      metadata: { to },
    });

    if (isPaymentError) {
      const detail = telnyxErrors.map((e) => `[${e.code}] ${e.title}: ${e.detail}`).join('; ');
      await notifyError({
        type: 'ColdSmsTelnyxPaymentError',
        leadId: to,
        error: new Error(
          `Cold SMS Telnyx payment/account error (HTTP ${httpStatus ?? 'unknown'}) - ` +
            `SMS to ${to} failed. Detail: ${detail || getErrorMessage(error)}`,
        ),
      });
    }

    throw new Error(`sendColdSms failed: ${getErrorMessage(error)}`);
  }
}

/**
 * Send a cold SMS to a phone number, respecting the Telnyx Long Code
 * rate limit (2/min). Uses isolated rate-limiter state - never competes
 * with MQL sms.ts sends.
 */
export function sendColdSms(to: string, message: string): Promise<ColdSmsResult> {
  if (getAvailableSlots() > 0) {
    _sentTimestamps.push(Date.now());
    return rawSendColdSms(to, message);
  }

  const delay = msUntilNextSlot();
  logger.info('sendColdSms: rate limited, queuing message', {
    to,
    queueSize: _queue.length + 1,
    retryInMs: delay,
  });

  const promise = new Promise<ColdSmsResult>((resolve, reject) => {
    _queue.push({ to, message, resolve, reject, enqueuedAt: Date.now() });
  });

  scheduleQueueProcessing();
  return promise;
}
