import { logger } from './logger';

export class SystemPausedError extends Error {
  constructor(context: string) {
    super(`system-guard: outbound blocked - system is paused [${context}]`);
    this.name = 'SystemPausedError';
  }
}

/**
 * Hard kill-switch for all outbound sends (SMS, calls, emails).
 * Throws SystemPausedError if SYSTEM_PAUSED=true in env.
 * Call this at the top of every function that makes an outbound API request.
 * To resume: set SYSTEM_PAUSED=false in .env on the server and restart PM2.
 */
export function assertSystemActive(context: string): void {
  if (process.env.SYSTEM_PAUSED === 'true') {
    logger.warn('system-guard: OUTBOUND BLOCKED - system is paused', { context });
    throw new SystemPausedError(context);
  }
}
