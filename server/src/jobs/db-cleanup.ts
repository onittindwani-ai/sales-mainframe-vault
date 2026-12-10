import axios from 'axios';
import { supabase } from '../db/client';
import { logger } from '../utils/logger';
import { notifyError } from '../utils/error-handler';

const ARCHIVE_DAYS_OLD = parseInt(process.env.CLEANUP_ARCHIVE_DAYS ?? '90', 10);
const ERROR_WEBHOOK_URL = process.env.ERROR_WEBHOOK_URL ?? '';
const ALERT_SUBJECT_PREFIX = process.env.ALERT_SUBJECT_PREFIX || 'MQL Outreach';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function postCleanupSummary(archivedCount: number): Promise<void> {
  if (!ERROR_WEBHOOK_URL) {
    logger.warn('db-cleanup: ERROR_WEBHOOK_URL not set, skipping summary post');
    return;
  }
  const body = {
    subject: `${ALERT_SUBJECT_PREFIX} - DB Cleanup Summary`,
    body: [
      `DB cleanup completed.`,
      `Archived ${archivedCount} log rows older than ${ARCHIVE_DAYS_OLD} days.`,
      `Timestamp: ${new Date().toISOString()}`,
      `Env: ${process.env.NODE_ENV ?? 'unknown'}`,
    ].join('\n'),
  };
  try {
    await axios.post(ERROR_WEBHOOK_URL, body, { timeout: 5000 });
    logger.info('db-cleanup: summary posted', { archivedCount });
  } catch (err) {
    logger.error('db-cleanup: failed to post summary', { error: getErrorMessage(err) });
  }
}

async function runDbCleanup(): Promise<void> {
  logger.info('db-cleanup: starting archive', { daysOld: ARCHIVE_DAYS_OLD });
  try {
    const { data, error } = await supabase.rpc('mql_archive_old_logs', {
      p_days_old: ARCHIVE_DAYS_OLD,
    });
    if (error) {
      logger.error('db-cleanup: archive RPC failed', { error });
      await notifyError({ type: 'DbCleanupFailed', error });
      return;
    }
    const archivedCount = typeof data === 'number' ? data : 0;
    logger.info('db-cleanup: archive complete', { archivedCount });
    await postCleanupSummary(archivedCount);
  } catch (err) {
    logger.error('db-cleanup: unexpected error', { error: getErrorMessage(err) });
    await notifyError({ type: 'DbCleanupUnexpectedError', error: err });
  }
}

export { runDbCleanup };
