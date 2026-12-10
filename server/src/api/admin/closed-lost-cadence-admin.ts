import { Request, Response } from 'express';
import { getClosedLostCadence, updateClosedLostCadence, CadenceSchedule } from '../../db/closed-lost-cadence';
import { logger } from '../../utils/logger';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── GET /api/closed-lost/cadence ─────────────────────────────────────────────

export async function getClosedLostCadenceHandler(req: Request, res: Response): Promise<void> {
  try {
    const schedule = await getClosedLostCadence();
    res.json({ success: true, data: schedule });
  } catch (err) {
    logger.error('getClosedLostCadenceHandler failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}

// ── PUT /api/closed-lost/cadence ─────────────────────────────────────────────

export async function updateClosedLostCadenceHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;
  const schedule    = body['schedule'] as CadenceSchedule | undefined;
  const description = typeof body['description'] === 'string' ? body['description'] : undefined;

  if (!schedule || !schedule.weeks) {
    res.status(400).json({ success: false, error: 'schedule.weeks is required' });
    return;
  }

  try {
    await updateClosedLostCadence(schedule, description);
    res.json({ success: true });
  } catch (err) {
    logger.error('updateClosedLostCadenceHandler failed', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
