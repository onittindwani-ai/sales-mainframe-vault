import { logger } from './logger';

export interface OutreachStep {
  step: number;
  // `scheduled_at_local` holds an ISO 8601 UTC instant; the key name is a stored data contract.
  action: string;
  scheduled_at_local: string;
  offset_minutes?: number;
  notes?: string;
}

export interface OutreachPlan {
  full_schedule: OutreachStep[];
}

export function parseNextStep(nextOutreachJson: string): OutreachStep | null {
  try {
    const parsed: unknown = JSON.parse(nextOutreachJson);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      'step' in parsed &&
      'action' in parsed &&
      'scheduled_at_local' in parsed &&
      typeof (parsed as Record<string, unknown>).step === 'number' &&
      typeof (parsed as Record<string, unknown>).action === 'string' &&
      typeof (parsed as Record<string, unknown>).scheduled_at_local === 'string'
    ) {
      return parsed as OutreachStep;
    }
    logger.error('parseNextStep: invalid shape', { parsed });
    return null;
  } catch (err) {
    logger.error('parseNextStep: JSON parse failed', { err, nextOutreachJson });
    return null;
  }
}

export function findNextStep(
  outreachPlan: OutreachPlan | string | null,
  currentStepNumber: number,
): OutreachStep | null {
  if (!outreachPlan) return null;
  const plan: OutreachPlan =
    typeof outreachPlan === 'string'
      ? (JSON.parse(outreachPlan) as OutreachPlan)
      : outreachPlan;
  const schedule = plan.full_schedule;
  if (!Array.isArray(schedule)) return null;
  const remaining = schedule.filter((s) => s.step > currentStepNumber);
  if (remaining.length === 0) return null;
  const sorted = [...remaining].sort((a, b) => a.step - b.step);
  return sorted[0] ?? null;
}

export function getActionType(action: string): 'call' | 'sms' | 'email' {
  if (action.startsWith('call_')) return 'call';
  if (action.startsWith('text_')) return 'sms';
  if (action.startsWith('email_')) return 'email';
  // Fallback: log warning and default to call
  logger.error('getActionType: unrecognised action pattern', { action });
  return 'call';
}
