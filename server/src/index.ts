import 'dotenv/config';
import path from 'path';
import express from 'express';
import { webhookRouter, adminRouter } from './api/router';
import { logger } from './utils/logger';
import { notifyError } from './utils/error-handler';
import { applyHttpLogger } from './utils/http-logger';
// All cron jobs are driven by Supabase pg_cron → pg_net → HTTP triggers:
//   /api/scheduler/run            (every 1 min)
//   /api/scheduler/booking-followup  (every 30 min)
//   /api/scheduler/chatback-followup (every 1 hour)
//   /api/scheduler/noshow-followup   (every 1 hour)
//   /api/scheduler/db-cleanup        (every 15 days at 3am)

const PORT = Number(process.env.PORT) || 3001;

applyHttpLogger();

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

app.use('/webhooks', webhookRouter);
app.use('/api', adminRouter);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'outreach-server', timestamp: new Date().toISOString() });
});

process.on('unhandledRejection', async (reason) => {
  logger.error('Unhandled rejection', { reason });
  await notifyError({ type: 'Scheduler Crash - unhandled rejection', error: reason });
});

process.on('uncaughtException', async (error) => {
  logger.error('Uncaught exception', { error });
  await notifyError({ type: 'Scheduler Crash - unhandled exception', error });
  process.exit(1);
});

app.listen(PORT, () => {
  logger.info(`MQL Server running on port ${PORT} [${process.env.NODE_ENV}]`);
  logger.info('All cron jobs driven by Supabase pg_cron - no in-process schedulers');
});

export default app;
