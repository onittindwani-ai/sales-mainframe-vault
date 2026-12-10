import { Request, Response } from 'express';
import { getCadenceConfig, updateCadenceConfig } from '../../db/mql-cadence';
import type { CadenceSchedule } from '../../db/mql-cadence';
import { logger } from '../../utils/logger';
import { cacheDel, CACHE_KEYS } from '../../utils/cache';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getCadence(req: Request, res: Response): Promise<void> {
  try {
    const name = typeof req.query['name'] === 'string' ? req.query['name'] : undefined;
    const data = await getCadenceConfig(name);

    if (!data) {
      res.status(404).json({ success: false, error: 'Cadence config not found' });
      return;
    }

    res.json({ success: true, data });
  } catch (error: unknown) {
    logger.error('getCadence handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}

export async function updateCadence(req: Request, res: Response): Promise<void> {
  try {
    const body = req.body as Record<string, unknown>;
    const name = body['cadence_name'];
    const schedule = body['schedule'];
    const description = typeof body['description'] === 'string' ? body['description'] : undefined;

    if (typeof name !== 'string' || name.trim().length === 0) {
      res.status(400).json({ success: false, error: 'cadence_name is required' });
      return;
    }

    if (!schedule || typeof schedule !== 'object') {
      res.status(400).json({ success: false, error: 'schedule is required and must be an object' });
      return;
    }

    await updateCadenceConfig(name, schedule as CadenceSchedule, description);
    await cacheDel(CACHE_KEYS.CADENCE);
    res.json({ success: true, data: null });
  } catch (error: unknown) {
    logger.error('updateCadence handler failed', { error });
    res.status(500).json({ success: false, error: getErrorMessage(error) });
  }
}
