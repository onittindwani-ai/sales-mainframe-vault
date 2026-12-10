import axios, { AxiosError } from 'axios';
import type { Lead } from '../db/leads';
import { getGeneratedSequence } from '../db/generated-sequences';
import { generateSmsSequence, SmsSequenceResult } from './sequence-generator';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';
import { assertSystemActive } from '../utils/system-guard';

// ── Telnyx Long Code rate limit: 2 messages per minute per number ─────────────
const WINDOW_MS    = 60_000;
const MAX_PER_WIN  = 2;
const QUEUE_TIMER_BUFFER_MS = 100; // small buffer so the oldest slot definitely expired

// ── Internal rate-limit queue ─────────────────────────────────────────────────
// All state is module-level singletons (safe in Node.js single-threaded model).

interface QueuedSms {
  lead: Lead;
  message: string;
  resolve: (result: SmsResult) => void;
  reject:  (err: Error)        => void;
  enqueuedAt: number;
}

const _sentTimestamps: number[] = []; // timestamps of every successfully initiated send
const _queue: QueuedSms[]       = [];
let   _processingTimer: ReturnType<typeof setTimeout> | null = null;
let   _queueRunning = false;

/** Prune expired timestamps and return how many slots are free right now. */
function getAvailableSlots(): number {
  const cutoff = Date.now() - WINDOW_MS;
  while (_sentTimestamps.length > 0 && (_sentTimestamps[0] as number) < cutoff) {
    _sentTimestamps.shift();
  }
  return MAX_PER_WIN - _sentTimestamps.length;
}

/** How many ms until the oldest send falls out of the window (+buffer). */
function msUntilNextSlot(): number {
  if (_sentTimestamps.length < MAX_PER_WIN) return 0;
  return Math.max(0, (_sentTimestamps[0] as number) + WINDOW_MS - Date.now()) + QUEUE_TIMER_BUFFER_MS;
}

/** Ensure the queue processor is scheduled (no-op if already running or scheduled). */
function scheduleQueueProcessing(): void {
  if (_queueRunning)           return; // processQueue will pick up new items itself
  if (_processingTimer !== null) return; // already scheduled
  const delay = msUntilNextSlot();
  _processingTimer = setTimeout(() => {
    _processingTimer = null;
    void processQueue();
  }, delay);
}

/**
 * Drain the queue one message at a time, respecting the rate limit.
 * Mutex (_queueRunning) ensures only one instance runs concurrently.
 */
async function processQueue(): Promise<void> {
  if (_queueRunning) return;
  _queueRunning = true;

  try {
    while (_queue.length > 0) {
      const slots = getAvailableSlots();
      if (slots === 0) {
        const delay = msUntilNextSlot();
        logger.info('smsQueue: rate limited, will retry', {
          queueSize: _queue.length,
          retryInMs: delay,
        });
        scheduleQueueProcessing();
        return;
      }

      const job = _queue.shift()!;
      _sentTimestamps.push(Date.now()); // consume slot before await (atomic in single-thread)

      try {
        const result = await rawSendSms(job.lead, job.message);
        logger.info('smsQueue: sent queued message', {
          leadId: job.lead.id,
          queuedAgoMs: Date.now() - job.enqueuedAt,
        });
        job.resolve(result);
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  } finally {
    _queueRunning = false;
    // Re-check: items may have arrived while we were finishing the last send
    if (_queue.length > 0 && _processingTimer === null) {
      scheduleQueueProcessing();
    }
  }
}

// ── Exported error class (kept for backward compat - no longer thrown) ────────
/** @deprecated sendSms now queues internally; this error is never thrown. */
export class TelnyxRateLimitError extends Error {
  constructor() {
    super(`Telnyx Long Code rate limit (${MAX_PER_WIN} msg/min) - message queued for retry`);
    this.name = 'TelnyxRateLimitError';
  }
}

export interface SmsResult {
  messageId: string;
  /** @alias messageId - kept for scheduler compatibility */
  telnyxMessageId: string;
}

const TELNYX_PAYMENT_ERROR_CODES = new Set(['10011', '10012', '10013', '40002']);

interface TelnyxApiError {
  code?:   string;
  title?:  string;
  detail?: string;
}

function parseTelnyxErrors(err: unknown): TelnyxApiError[] {
  if (!(err instanceof AxiosError)) return [];
  const data   = err.response?.data as Record<string, unknown> | undefined;
  const errors = data?.['errors'];
  if (Array.isArray(errors)) return errors as TelnyxApiError[];
  return [];
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Raw Telnyx API call - no rate-limit logic. Only called by sendSms / processQueue. */
async function rawSendSms(lead: Lead, message: string): Promise<SmsResult> {
  const apiKey             = process.env.TELNYX_API_KEY;
  const fromNumber         = process.env.TELNYX_FROM_NUMBER;
  const messagingProfileId = process.env.TELNYX_MESSAGING_PROFILE_ID;

  if (!apiKey || !fromNumber || !messagingProfileId) {
    throw new Error(
      'Missing Telnyx env vars: TELNYX_API_KEY, TELNYX_FROM_NUMBER, TELNYX_MESSAGING_PROFILE_ID',
    );
  }

  // Normalize phone: ensure E.164 with +1 country code for US numbers
  let toPhone = (lead.phone ?? '').trim();
  if (!toPhone) throw new Error('sendSms: lead has no phone number');
  // Strip non-digit chars to get raw digits
  const digitsOnly = toPhone.replace(/\D/g, '');
  if (!toPhone.startsWith('+')) {
    // No + prefix: assume US if 10 digits, otherwise prepend + as-is
    toPhone = digitsOnly.length === 10 ? `+1${digitsOnly}` : `+${digitsOnly}`;
  } else if (toPhone === '+1' || digitsOnly.length < 10) {
    // Just a country code stub or too short to be valid
    throw new Error(`sendSms: invalid phone number - too short: ${lead.phone}`);
  } else if (digitsOnly.length === 10) {
    // Has + prefix but only 10 digits - country code missing, assume US
    toPhone = `+1${digitsOnly}`;
  }
  // else: starts with + and has 11+ digits - treat as valid E.164

  logger.debug('rawSendSms', { leadId: lead.id, phone: toPhone });
  assertSystemActive('sms:rawSendSms');

  try {
    const response = await axios.post(
      'https://api.telnyx.com/v2/messages',
      {
        to:                   toPhone,
        from:                 fromNumber,
        text:                 message,
        messaging_profile_id: messagingProfileId,
      },
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        timeout: 10000,
      },
    );

    const data      = response.data as Record<string, Record<string, unknown>>;
    const messageId = (data['data']?.['id'] as string) ?? '';
    return { messageId, telnyxMessageId: messageId };
  } catch (error: unknown) {
    logger.error('rawSendSms failed', { leadId: lead.id, error });

    const telnyxErrors = parseTelnyxErrors(error);
    const httpStatus   = error instanceof AxiosError ? error.response?.status : undefined;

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
        type:   'TelnyxPaymentOrAccountError',
        leadId: lead.id,
        error:  new Error(
          `Telnyx payment/account error (HTTP ${httpStatus ?? 'unknown'}) - ` +
          `SMS to ${lead.phone} failed. Detail: ${detail || getErrorMessage(error)}`,
        ),
      });
    }

    throw new Error(`sendSms failed: ${getErrorMessage(error)}`);
  }
}

/**
 * Send an SMS to a lead, respecting the Telnyx Long Code rate limit (2/min).
 *
 * If the rate limit is currently reached, the message is added to an internal
 * in-process queue and sent automatically as soon as a slot becomes available.
 * The returned Promise resolves only when the message has actually been sent.
 * Messages are NEVER silently dropped.
 */
export function sendSms(lead: Lead, message: string): Promise<SmsResult> {
  // Fast path: slot available - consume token synchronously then send.
  // The push() is synchronous so no concurrent call can steal the same slot
  // (Node.js single-threaded guarantee).
  if (getAvailableSlots() > 0) {
    _sentTimestamps.push(Date.now());
    return rawSendSms(lead, message);
  }

  // Slow path: rate limited - enqueue and resolve when a slot opens.
  const delay = msUntilNextSlot();
  logger.info('sendSms: rate limited, queuing message', {
    leadId:       lead.id,
    queueSize:    _queue.length + 1,
    retryInMs:    delay,
  });

  const promise = new Promise<SmsResult>((resolve, reject) => {
    _queue.push({ lead, message, resolve, reject, enqueuedAt: Date.now() });
  });

  scheduleQueueProcessing();
  return promise;
}

export async function getOrGenerateSmsSequence(lead: Lead): Promise<SmsSequenceResult> {
  logger.debug('getOrGenerateSmsSequence', { leadId: lead.id });

  const existing = await getGeneratedSequence(lead.id);
  if (existing && existing.sms_1 && existing.sms_generation_status === 'generated') {
    return {
      sms1: existing.sms_1 ?? '',
      sms2: existing.sms_2 ?? '',
      sms3: existing.sms_3 ?? '',
      sms4: existing.sms_4 ?? '',
      sms5: existing.sms_5 ?? '',
      sms6: existing.sms_6 ?? '',
      sms7: existing.sms_7 ?? '',
    };
  }

  return generateSmsSequence(lead);
}
