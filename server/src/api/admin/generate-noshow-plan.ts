import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';
import { BUSINESS_TIMEZONE, getTimezoneOffsetMinutes } from '../../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CadenceStep {
  step_number: number;
  day_number: number;
  action_type: string;
}

interface NoshowCadenceConfig {
  steps: CadenceStep[];
}

interface PlanStep {
  step: number;
  day: number;
  action: string;
  scheduled_at_local: string;
}

interface DateComponents {
  year: number;
  month: number;
  day: number;
  weekday: number; // 0=Sun … 6=Sat
}

// ── Constants ─────────────────────────────────────────────────────────────────

// Business hours window for outreach: 10:00 AM - 1:59 PM business time
const BIZ_HOUR_START = 10;
const BIZ_HOUR_END = 13; // inclusive

// ── Date helpers ──────────────────────────────────────────────────────────────

/**
 * Convert a business-timezone wall-clock date/time to a UTC Date.
 * Two-pass to handle DST correctly.
 */
function businessTimeToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const approx = new Date(wallClock - getTimezoneOffsetMinutes(new Date(wallClock)) * 60000);
  const offset = getTimezoneOffsetMinutes(approx);
  return new Date(wallClock - offset * 60000);
}

function getBusinessToday(): DateComponents {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(now);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: parseInt(get('year'), 10),
    month: parseInt(get('month'), 10),
    day: parseInt(get('day'), 10),
    weekday: weekdayMap[get('weekday')] ?? 1,
  };
}

function addBusinessDays(base: DateComponents, n: number): DateComponents {
  const date = new Date(Date.UTC(base.year, base.month - 1, base.day));
  let remaining = n;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const dow = date.getUTCDay();
    if (dow !== 0 && dow !== 6) remaining--;
  }
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
  };
}

function toNextBusinessDay(d: DateComponents): DateComponents {
  if (d.weekday === 0) return addBusinessDays(d, 1);
  if (d.weekday === 6) return addBusinessDays(d, 2);
  return d;
}

// ── Plan builder ──────────────────────────────────────────────────────────────

/**
 * Split the business hours window into N equal slices and pick a random
 * minute within each slice, guaranteeing ascending times for same-day steps.
 */
function assignTimesForDay(stepCount: number): Array<{ hour: number; minute: number }> {
  const totalMins = (BIZ_HOUR_END - BIZ_HOUR_START + 1) * 60;
  const sliceSize = Math.floor(totalMins / stepCount);
  const times: Array<{ hour: number; minute: number }> = [];
  for (let i = 0; i < stepCount; i++) {
    const sliceStart = BIZ_HOUR_START * 60 + i * sliceSize;
    const offset = Math.floor(Math.random() * sliceSize);
    const total = sliceStart + offset;
    times.push({ hour: Math.floor(total / 60), minute: total % 60 });
  }
  return times;
}

function buildPlanStep(
  step: CadenceStep,
  date: DateComponents,
  hour: number,
  minute: number,
): PlanStep {
  const utcDate = businessTimeToUtc(date.year, date.month, date.day, hour, minute);
  return {
    step:             step.step_number,
    day:              step.day_number,
    action:           step.action_type,
    scheduled_at_local: utcDate.toISOString(),
  };
}

// ── Handler ───────────────────────────────────────────────────────────────────

const NOSHOW_PLAN_API_KEY = process.env.NOSHOW_PLAN_API_KEY ?? '';

export async function generateNoshowPlan(req: Request, res: Response): Promise<void> {
  const authHeader = req.headers['authorization'] ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!NOSHOW_PLAN_API_KEY || token !== NOSHOW_PLAN_API_KEY) {
    logger.warn('generateNoshowPlan: unauthorized', { ip: req.ip });
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  const { data: cadenceRow, error: cadenceErr } = await supabase
    .from('mql_cadence_config')
    .select('schedule')
    .eq('cadence_name', 'noshow_standard')
    .eq('is_active', true)
    .single();

  if (cadenceErr || !cadenceRow) {
    logger.error('generateNoshowPlan: cadence not found', { error: cadenceErr });
    res.status(500).json({ success: false, error: 'noshow_standard cadence not configured in DB' });
    return;
  }

  const cadence = (cadenceRow as { schedule: NoshowCadenceConfig }).schedule;
  const steps = [...cadence.steps].sort((a, b) => a.step_number - b.step_number);

  const day1 = toNextBusinessDay(getBusinessToday());

  // Group steps by day_number, resolve each group to a calendar date, assign times
  const stepsByDay = new Map<number, CadenceStep[]>();
  for (const step of steps) {
    const bucket = stepsByDay.get(step.day_number) ?? [];
    bucket.push(step);
    stepsByDay.set(step.day_number, bucket);
  }

  const fullSchedule: PlanStep[] = [];

  for (const [dayNumber, daySteps] of Array.from(stepsByDay.entries()).sort(([a], [b]) => a - b)) {
    const date = dayNumber === 1 ? day1 : addBusinessDays(day1, dayNumber - 1);
    const sortedSteps = [...daySteps].sort((a, b) => a.step_number - b.step_number);
    const times = assignTimesForDay(sortedSteps.length);
    sortedSteps.forEach((step, i) => {
      fullSchedule.push(buildPlanStep(step, date, times[i]!.hour, times[i]!.minute));
    });
  }

  fullSchedule.sort((a, b) => a.step - b.step);

  const generatedAtLocal = new Date().toISOString();

  logger.info('generateNoshowPlan: plan generated', { steps: fullSchedule.length });

  res.json({
    generated_at_local: generatedAtLocal,
    timezone:         BUSINESS_TIMEZONE,
    full_schedule:    fullSchedule,
    next_outreach:    fullSchedule[0] ?? null,
  });
}
