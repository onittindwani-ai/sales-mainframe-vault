import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';
import { logger } from './logger';

// ── Redis client ──────────────────────────────────────────────────────────────

let _redis: Redis | null = null;

function getRedis(): Redis | null {
  if (_redis) return _redis;
  const url   = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    logger.warn('cache: UPSTASH_REDIS_REST_URL / TOKEN not set - caching disabled');
    return null;
  }
  _redis = new Redis({ url, token });
  return _redis;
}

// ── Rate limiter (100 req/min per IP on admin routes) ─────────────────────────

let _rl: Ratelimit | null = null;

export function getRateLimiter(): Ratelimit | null {
  if (_rl) return _rl;
  const r = getRedis();
  if (!r) return null;
  _rl = new Ratelimit({
    redis: r,
    limiter: Ratelimit.slidingWindow(100, '60 s'),
    prefix: 'mql:rl:admin',
    analytics: true,
  });
  return _rl;
}

// ── Cache helpers ─────────────────────────────────────────────────────────────

export async function cacheGet<T>(key: string): Promise<T | null> {
  const r = getRedis();
  if (!r) return null;
  try {
    const raw = await r.get<T>(key);
    return raw ?? null;
  } catch (err) {
    logger.warn('cache get failed', { key, err });
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const r = getRedis();
  if (!r) return;
  try {
    await r.set(key, value, { ex: ttlSeconds });
  } catch (err) {
    logger.warn('cache set failed', { key, err });
  }
}

export async function cacheDel(...keys: string[]): Promise<void> {
  const r = getRedis();
  if (!r) return;
  try {
    await r.del(...keys);
  } catch (err) {
    logger.warn('cache del failed', { keys, err });
  }
}

/** Wrap an async factory with cache. Returns cached data or calls factory + stores result. */
export async function cached<T>(
  key: string,
  ttlSeconds: number,
  factory: () => Promise<T>,
): Promise<T> {
  const hit = await cacheGet<T>(key);
  if (hit !== null) return hit;
  const fresh = await factory();
  await cacheSet(key, fresh, ttlSeconds);
  return fresh;
}

// ── Cache key constants ───────────────────────────────────────────────────────

export const CACHE_KEYS = {
  DASHBOARD_STATS:    'mql:dashboard:stats',
  SMS_ANALYTICS:      'mql:analytics:sms',
  CALL_ANALYTICS:     'mql:analytics:calls',
  INSTANTLY_ANALYTICS:'mql:analytics:instantly',
  DB_EMAIL_ANALYTICS:      'mql:analytics:email-db',
  MQL_OUTREACH_ANALYTICS:  (lt: string) => `mql:analytics:mql-outreach:${lt}`,
  CONVERSATIONS_LIST: (ch: string, q: string, p: number, st?: string) =>
    `mql:conv:list:${ch}:${q}:${p}:${st ?? ''}`,
  LEAD_CONV:          (id: string) => `mql:conv:lead:${id}`,
  LEAD_CALLS:         (id: string) => `mql:calls:lead:${id}`,
  SMS_SEQS:           'mql:seqs:sms',
  EMAIL_SEQS:         'mql:seqs:email',
  CADENCE:            'mql:cadence',
  LOGS:               (page: number, filters: string) => `mql:logs:${page}:${filters}`,
  LEADS:              (page: number, filters: string) => `mql:leads:${page}:${filters}`,
} as const;

// TTLs in seconds
export const TTL = {
  DASHBOARD:    30,
  ANALYTICS:    300,   // 5 min
  INSTANTLY:    600,   // 10 min
  CONVERSATIONS: 60,
  SEQS:         300,
  CADENCE:      300,
  LOGS:          30,
  LEADS:         30,
} as const;
