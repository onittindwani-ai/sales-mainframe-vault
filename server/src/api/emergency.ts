import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../db/client';
import { logger } from '../utils/logger';
import { envList } from '../config/business';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    if (typeof e['message'] === 'string') return e['message'];
  }
  return String(error);
}

// IDs of the automations to stop on an emergency pause (comma-separated env vars).
const N8N_WORKFLOW_IDS = envList('N8N_PAUSE_WORKFLOW_IDS');
const INSTANTLY_CAMPAIGN_IDS = envList('INSTANTLY_PAUSE_CAMPAIGN_IDS');

function checkAdminSecret(req: Request, res: Response): boolean {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) {
    res.status(500).json({ success: false, error: 'ADMIN_SECRET not configured on server' });
    return false;
  }
  if (req.headers['x-admin-secret'] !== secret) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

// ── n8n ──────────────────────────────────────────────────────────────────────

async function pauseN8nWorkflows(): Promise<{
  paused: string[];
  already_inactive: string[];
  failed: string[];
}> {
  const n8nBase = process.env.N8N_BASE_URL ?? '';
  const n8nKey = process.env.N8N_API_KEY ?? '';
  const paused: string[] = [];
  const already_inactive: string[] = [];
  const failed: string[] = [];

  await Promise.all(
    N8N_WORKFLOW_IDS.map(async (wfId) => {
      try {
        const { data } = await axios.get(`${n8nBase}/api/v1/workflows/${wfId}`, {
          headers: { 'X-N8N-API-KEY': n8nKey },
          timeout: 10000,
        });
        if (!(data as { active?: boolean }).active) {
          already_inactive.push(wfId);
          logger.info('emergency:pause:n8n:already-inactive', { wfId });
          return;
        }
        await axios.patch(
          `${n8nBase}/api/v1/workflows/${wfId}`,
          { active: false },
          { headers: { 'X-N8N-API-KEY': n8nKey, 'Content-Type': 'application/json' }, timeout: 10000 },
        );
        paused.push(wfId);
        logger.info('emergency:pause:n8n:paused', { wfId });
      } catch (err) {
        failed.push(wfId);
        logger.warn('emergency:pause:n8n:workflow-failed', { wfId, error: getErrorMessage(err) });
      }
    }),
  );

  return { paused, already_inactive, failed };
}

async function stopN8nRunningExecutions(): Promise<{ stopped: number; failed: number }> {
  const n8nBase = process.env.N8N_BASE_URL ?? '';
  const n8nKey = process.env.N8N_API_KEY ?? '';
  let stopped = 0;
  let failed = 0;

  try {
    const { data } = await axios.get(`${n8nBase}/api/v1/executions?status=running&limit=100`, {
      headers: { 'X-N8N-API-KEY': n8nKey },
      timeout: 10000,
    });
    const executions = (data as { data?: Array<{ id: string }> })?.data ?? [];
    logger.info('emergency:pause:n8n:running-executions', { count: executions.length });

    await Promise.all(
      executions.map(async (exec) => {
        try {
          await axios.post(
            `${n8nBase}/api/v1/executions/${exec.id}/stop`,
            {},
            { headers: { 'X-N8N-API-KEY': n8nKey }, timeout: 10000 },
          );
          stopped++;
          logger.info('emergency:pause:n8n:execution-stopped', { execId: exec.id });
        } catch (err) {
          failed++;
          logger.warn('emergency:pause:n8n:execution-stop-failed', { execId: exec.id, error: getErrorMessage(err) });
        }
      }),
    );
  } catch (err) {
    logger.warn('emergency:pause:n8n:list-executions-failed', { error: getErrorMessage(err) });
  }

  return { stopped, failed };
}

// ── Instantly ─────────────────────────────────────────────────────────────────

async function pauseInstantlyCampaigns(): Promise<{ paused: string[]; failed: string[] }> {
  const apiKey = process.env.INSTANTLY_API_KEY ?? '';
  const paused: string[] = [];
  const failed: string[] = [];

  await Promise.all(
    INSTANTLY_CAMPAIGN_IDS.map(async (campaignId) => {
      try {
        await axios.post(
          'https://api.instantly.ai/api/v1/campaign/pause',
          { api_key: apiKey, campaign_id: campaignId },
          { headers: { 'Content-Type': 'application/json' }, timeout: 10000 },
        );
        paused.push(campaignId);
        logger.info('emergency:pause:instantly:paused', { campaignId });
      } catch (err) {
        failed.push(campaignId);
        logger.warn('emergency:pause:instantly:failed', { campaignId, error: getErrorMessage(err) });
      }
    }),
  );

  return { paused, failed };
}

// ── DB ────────────────────────────────────────────────────────────────────────

async function pauseLeadsInDb(): Promise<number> {
  const { data, error } = await supabase.rpc('emergency_pause_leads');
  if (error) throw new Error(getErrorMessage(error));
  return (data as { paused_count?: number })?.paused_count ?? 0;
}

async function resumeLeadsInDb(pausedBefore?: string): Promise<number> {
  const params: Record<string, unknown> = {};
  if (pausedBefore) params['p_paused_before'] = pausedBefore;
  const { data, error } = await supabase.rpc('emergency_resume_leads', params);
  if (error) throw new Error(getErrorMessage(error));
  return (data as { resumed_count?: number })?.resumed_count ?? 0;
}

// ── Route handlers ────────────────────────────────────────────────────────────

export async function handleEmergencyPause(req: Request, res: Response): Promise<void> {
  if (!checkAdminSecret(req, res)) return;
  logger.warn('emergency:pause:initiated', { ip: req.ip, ua: req.headers['user-agent'] });

  try {
    const [leadsCount, n8nWorkflows, n8nExecs, instantly] = await Promise.all([
      pauseLeadsInDb(),
      pauseN8nWorkflows(),
      stopN8nRunningExecutions(),
      pauseInstantlyCampaigns(),
    ]);

    const result = {
      success: true,
      db: {
        leads_paused: leadsCount,
      },
      n8n: {
        workflows_paused: n8nWorkflows.paused.length,
        workflows_already_inactive: n8nWorkflows.already_inactive.length,
        workflows_failed: n8nWorkflows.failed,
        executions_stopped: n8nExecs.stopped,
        executions_stop_failed: n8nExecs.failed,
      },
      instantly: {
        campaigns_paused: instantly.paused.length,
        campaigns_failed: instantly.failed,
      },
    };

    logger.warn('emergency:pause:complete', result);
    res.json(result);
  } catch (err) {
    logger.error('emergency:pause:fatal', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

export async function handleEmergencyResume(req: Request, res: Response): Promise<void> {
  if (!checkAdminSecret(req, res)) return;
  const pausedBefore = typeof req.body?.paused_before === 'string' ? req.body.paused_before : undefined;
  logger.warn('emergency:resume:initiated', { ip: req.ip, pausedBefore });

  try {
    const resumed = await resumeLeadsInDb(pausedBefore);
    res.json({ success: true, leads_resumed: resumed });
  } catch (err) {
    logger.error('emergency:resume:fatal', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
