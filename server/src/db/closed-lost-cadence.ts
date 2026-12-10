import { supabase } from './client';
import { logger } from '../utils/logger';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface CadenceStep {
  step: number;
  action: string;
  offset_minutes?: number;
}

export interface CadenceDay {
  day: number;
  steps: CadenceStep[];
}

export interface CadenceWeek {
  week: number;
  days: CadenceDay[];
}

export interface CadenceSchedule {
  weeks: CadenceWeek[];
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ── Fetch cadence ─────────────────────────────────────────────────────────────

export async function getClosedLostCadence(): Promise<CadenceSchedule> {
  logger.debug('getClosedLostCadence');
  const { data, error } = await supabase
    .from('closed_lost_cadence_config')
    .select('schedule')
    .eq('cadence_key', 'closed_lost_standard')
    .single();
  if (error || !data) {
    logger.error('getClosedLostCadence failed', { error });
    throw new Error(`getClosedLostCadence failed: ${getErrorMessage(error ?? 'no row found')}`);
  }
  return (data as { schedule: CadenceSchedule }).schedule;
}

// ── Update cadence ────────────────────────────────────────────────────────────

export async function updateClosedLostCadence(
  schedule: CadenceSchedule,
  description?: string,
): Promise<void> {
  logger.debug('updateClosedLostCadence');
  const updatePayload: Record<string, unknown> = {
    schedule,
    updated_at: new Date().toISOString(),
  };
  if (description !== undefined) updatePayload['description'] = description;

  const { error } = await supabase
    .from('closed_lost_cadence_config')
    .update(updatePayload)
    .eq('cadence_key', 'closed_lost_standard');
  if (error) {
    logger.error('updateClosedLostCadence failed', { error });
    throw new Error(getErrorMessage(error));
  }
}

// ── Build flat schedule from cadence ─────────────────────────────────────────

export interface FlatStep {
  step: number;
  action: string;
  weekOffset: number;
  dayOffset: number;
  offsetMinutes: number;
}

/**
 * Flatten the cadence schedule into an ordered list of steps with day offsets.
 * weekOffset: 0-indexed week number. dayOffset: day within the week (1-5).
 */
export function flattenCadence(schedule: CadenceSchedule): FlatStep[] {
  const steps: FlatStep[] = [];
  for (const week of schedule.weeks) {
    for (const day of week.days) {
      let stepOffsetMinutes = 0;
      for (const step of day.steps) {
        stepOffsetMinutes += step.offset_minutes ?? 0;
        steps.push({
          step:          step.step,
          action:        step.action,
          weekOffset:    week.week - 1,
          dayOffset:     day.day,
          offsetMinutes: stepOffsetMinutes,
        });
      }
    }
  }
  return steps.sort((a, b) => a.step - b.step);
}
