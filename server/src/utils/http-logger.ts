import axios, { AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { supabase } from '../db/client';
import { logger } from './logger';

interface HttpLogEntry {
  method: string;
  url: string;
  request_headers: Record<string, unknown>;
  request_body: unknown;
  request_params: unknown;
  response_status: number | null;
  response_headers: Record<string, unknown> | null;
  response_body: unknown;
  duration_ms: number;
  error: string | null;
}

async function persistLog(entry: HttpLogEntry): Promise<void> {
  try {
    await supabase.from('http_request_logs').insert({
      method: entry.method,
      url: entry.url,
      request_headers: entry.request_headers,
      request_body: entry.request_body ?? null,
      request_params: entry.request_params ?? null,
      response_status: entry.response_status,
      response_headers: entry.response_headers,
      response_body: entry.response_body ?? null,
      duration_ms: entry.duration_ms,
      error: entry.error,
    });
  } catch (err) {
    logger.warn('http-logger: failed to persist log entry', {
      url: entry.url,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

const SECRET_KEY = /authorization|cookie|secret|password|token|signature|api[-_]?key|^key$|[-_]key$|joinurl/i;

/** Deep copy with every secret-looking field replaced. */
function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 8) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? '[REDACTED]' : redact(val, depth + 1);
  }
  return out;
}

/** Secrets inside plain strings: bearer values and key=value pairs (URLs, form bodies). */
function redactText(text: string): string {
  return text
    .replace(/(\/access-tokens\/)[^/?\s]+/g, '$1[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, '$1 [REDACTED]')
    .replace(/((?:api[-_]?key|token|secret|password|signature|key)=)[^&\s"']+/gi, '$1[REDACTED]');
}

/** Webhook URLs carry their secret in the path, so hide them completely. */
function redactUrl(url: string): string {
  const isWebhook = Object.entries(process.env)
    .some(([name, v]) => /WEBHOOK_URL$/.test(name) && typeof v === 'string' && v !== '' && url.startsWith(v));
  return isWebhook ? '[REDACTED]' : redactText(url);
}

function sanitizeHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  return redact({ ...headers }) as Record<string, unknown>;
}

export function applyHttpLogger(): void {
  // Request interceptor - stamp start time
  axios.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    (config as InternalAxiosRequestConfig & { _startMs?: number })._startMs = Date.now();
    return config;
  });

  // Response interceptor - log success
  axios.interceptors.response.use(
    (response: AxiosResponse) => {
      const config = response.config as AxiosRequestConfig & { _startMs?: number };
      const durationMs = config._startMs ? Date.now() - config._startMs : 0;
      void persistLog({
        method: (config.method ?? 'GET').toUpperCase(),
        url: redactUrl(response.config.url ?? ''),
        request_headers: sanitizeHeaders((config.headers as Record<string, unknown>) ?? {}),
        request_body: config.data ? redact((() => { try { return typeof config.data === 'string' ? JSON.parse(config.data) : config.data; } catch { return config.data; } })()) : null,
        request_params: redact(config.params ?? null),
        response_status: response.status,
        response_headers: sanitizeHeaders(response.headers as Record<string, unknown>),
        response_body: redact(response.data),
        duration_ms: durationMs,
        error: null,
      });
      return response;
    },
    // Error interceptor - log failures
    (error: unknown) => {
      const axiosError = error as { config?: AxiosRequestConfig & { _startMs?: number }; response?: AxiosResponse; message?: string };
      const config = axiosError.config ?? {};
      const durationMs = config._startMs ? Date.now() - config._startMs : 0;
      void persistLog({
        method: (config.method ?? 'GET').toUpperCase(),
        url: redactUrl(config.url ?? ''),
        request_headers: sanitizeHeaders((config.headers as Record<string, unknown>) ?? {}),
        request_body: config.data ? redact((() => { try { return typeof config.data === 'string' ? JSON.parse(config.data) : config.data; } catch { return config.data; } })()) : null,
        request_params: redact(config.params ?? null),
        response_status: axiosError.response?.status ?? null,
        response_headers: axiosError.response ? sanitizeHeaders(axiosError.response.headers as Record<string, unknown>) : null,
        response_body: redact(axiosError.response?.data ?? null),
        duration_ms: durationMs,
        error: axiosError.message ?? 'unknown error',
      });
      return Promise.reject(error);
    },
  );

  logger.info('http-logger: axios interceptors registered - all HTTP requests will be logged to http_request_logs');
}
