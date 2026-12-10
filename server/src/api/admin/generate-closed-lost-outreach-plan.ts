import { Request, Response } from 'express';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';
import { BUSINESS_TIMEZONE, getTimezoneOffsetMinutes } from '../../config/business';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CadenceStep {
  step: number;
  action: string;
  offset_minutes?: number;
}

interface CadenceDay {
  day: number;
  steps: CadenceStep[];
}

interface CadenceWeek {
  week: number;
  days: CadenceDay[];
}

interface CadenceSchedule {
  weeks: CadenceWeek[];
}

interface ScheduleEntry {
  step: number;
  action: string;
  scheduled_at_local: string;
  week: number;
  day: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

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

// ── Schedule builder ──────────────────────────────────────────────────────────

function buildSchedule(cadence: CadenceSchedule, startLocal: Date): ScheduleEntry[] {
  const fullSchedule: ScheduleEntry[] = [];

  for (const week of cadence.weeks) {
    const weekOffset = week.week - 1;
    for (const dayEntry of week.days) {
      // absoluteDayOffset is 0-indexed days from enrollment (Day 1 = offset 0)
      const absoluteDayOffset = weekOffset * 7 + (dayEntry.day - 1);
      const baseTime = addDays(startLocal, absoluteDayOffset);
      let cumulativeMinutes = 0;
      for (const s of dayEntry.steps) {
        cumulativeMinutes += s.offset_minutes ?? 0;
        fullSchedule.push({
          step:             s.step,
          action:           s.action,
          scheduled_at_local: addMinutes(baseTime, cumulativeMinutes).toISOString(),
          week:             week.week,
          day:              absoluteDayOffset + 1, // 1-indexed calendar day
        });
      }
    }
  }

  return fullSchedule.sort((a, b) => a.step - b.step);
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function generateClosedLostOutreachPlan(_req: Request, res: Response): Promise<void> {
  const { data: row, error } = await supabase
    .from('closed_lost_cadence_config')
    .select('schedule')
    .eq('cadence_key', 'closed_lost_standard')
    .single();

  if (error || !row) {
    logger.error('generateClosedLostOutreachPlan: cadence not found', { error: getErrorMessage(error) });
    res.status(500).json({ success: false, error: 'closed_lost_standard cadence not found' });
    return;
  }

  const cadence = (row as { schedule: CadenceSchedule }).schedule;

  const now           = new Date();
  const offsetMinutes = getTimezoneOffsetMinutes(now);
  const startLocal    = getBusinessNow(now, offsetMinutes);
  const adjustedStart = addMinutes(startLocal, -offsetMinutes); // back to a UTC instant, same as MQL
  const fullSchedule  = buildSchedule(cadence, adjustedStart);

  // Add 10-minute buffer to step 1
  if (fullSchedule.length > 0 && fullSchedule[0]) {
    fullSchedule[0] = {
      ...fullSchedule[0],
      scheduled_at_local: addMinutes(new Date(fullSchedule[0].scheduled_at_local), 10).toISOString(),
    };
  }

  const nextOutreach = fullSchedule[0] ?? null;

  logger.info('generateClosedLostOutreachPlan', { steps: fullSchedule.length });

  res.json({
    generated_at_local: adjustedStart.toISOString(),
    timezone:         BUSINESS_TIMEZONE,
    full_schedule:    fullSchedule,
    next_outreach:    nextOutreach,
  });
}
