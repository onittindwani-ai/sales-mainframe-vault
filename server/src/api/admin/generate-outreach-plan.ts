import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';
import { BUSINESS_TIMEZONE, getTimezoneOffsetMinutes } from '../../config/business';

// Wall-clock time in the business timezone, carried in a Date object.
function getBusinessNow(now: Date, offsetMinutes: number): Date {
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + offsetMinutes * 60000);
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return d;
}

function addMinutes(base: Date, minutes: number): Date {
  const d = new Date(base);
  d.setMinutes(d.getMinutes() + minutes);
  return d;
}

function randomGapMinutes(): number {
  return 10 + Math.floor(Math.random() * 6); // 10-15
}

function buildSchedule(cadence: Record<string, string[]>, startLocal: Date) {
  const fullSchedule: Array<{
    step: number;
    action: string;
    scheduled_at_local: string;
    week: number;
    day: number;
  }> = [];

  let stepCounter = 1;

  for (const [dayKey, actions] of Object.entries(cadence)) {
    const dayNum = parseInt(dayKey.replace('day_', ''), 10);
    const dayOffset = dayNum - 1;
    const baseTime = addDays(startLocal, dayOffset);
    const week = Math.ceil(dayNum / 7);

    actions.forEach((action, index) => {
      const gapMins = index === 0 ? 0 : randomGapMinutes();
      const scheduledTime = index === 0 ? baseTime : addMinutes(baseTime, gapMins);
      fullSchedule.push({
        step: stepCounter++,
        action,
        scheduled_at_local: scheduledTime.toISOString(),
        week,
        day: dayNum,
      });
    });
  }

  return fullSchedule;
}

export async function generateOutreachPlan(req: Request, res: Response): Promise<void> {
  const { mql_lead_new_or_existing } = req.body as { mql_lead_new_or_existing?: string };

  if (mql_lead_new_or_existing !== 'new' && mql_lead_new_or_existing !== 'existing') {
    res.status(400).json({
      success: false,
      error: 'mql_lead_new_or_existing must be "new" or "existing"',
    });
    return;
  }

  const cadenceName = mql_lead_new_or_existing === 'new' ? 'mql_new' : 'mql_existing';

  const { data: cadenceRows, error: cadenceError } = await supabase.rpc('mql_get_cadence_config', {
    p_cadence_name: cadenceName,
  });

  if (cadenceError || !cadenceRows || (Array.isArray(cadenceRows) && cadenceRows.length === 0)) {
    logger.error('generateOutreachPlan: cadence config not found', { cadenceName, cadenceError });
    res.status(500).json({ success: false, error: `Cadence config not found: ${cadenceName}` });
    return;
  }

  const row = Array.isArray(cadenceRows) ? cadenceRows[0] : cadenceRows;
  const cadence = (row as { schedule: Record<string, string[]> }).schedule;

  const now = new Date();
  const offsetMinutes = getTimezoneOffsetMinutes(now);
  const startLocal = getBusinessNow(now, offsetMinutes);
  const adjustedStart = addMinutes(startLocal, -offsetMinutes);
  const fullSchedule = buildSchedule(cadence, adjustedStart);

  // Step 1 goes out FIRST_CALL_DELAY_MINUTES after enrolment (default 2)
  const firstDelay = Number(process.env.FIRST_CALL_DELAY_MINUTES ?? 2);
  if (fullSchedule.length > 0 && fullSchedule[0]) {
    fullSchedule[0] = {
      ...fullSchedule[0],
      scheduled_at_local: addMinutes(new Date(fullSchedule[0].scheduled_at_local), firstDelay).toISOString(),
    };
  }

  const nextOutreach = fullSchedule[0] ?? null;

  logger.info('generateOutreachPlan', {
    leadType: mql_lead_new_or_existing,
    cadence: cadenceName,
    steps: fullSchedule.length,
  });

  res.json({
    generated_at_local: adjustedStart.toISOString(),
    timezone: BUSINESS_TIMEZONE,
    full_schedule: fullSchedule,
    next_outreach: nextOutreach,
  });
}
