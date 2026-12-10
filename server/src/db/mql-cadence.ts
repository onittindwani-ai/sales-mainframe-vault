import { supabase } from './client';
import { logger } from '../utils/logger';

export interface OutreachStep {
  step: number;
  action: string;
  scheduled_at_local: string;
  offset_minutes?: number;
  notes?: string;
}

export interface OutreachPlan {
  full_schedule: OutreachStep[];
}

export interface CadenceDay {
  day: number;
  steps: Array<{
    step: number;
    action: string;
    offset_minutes?: number;
    notes?: string;
  }>;
}

export interface CadenceWeek {
  week: number;
  days: CadenceDay[];
}

export interface CadenceSchedule {
  weeks: CadenceWeek[];
}

export interface CadenceConfig {
  id: string;
  cadence_name: string;
  description: string | null;
  schedule: CadenceSchedule;
  is_active: boolean;
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getCadenceConfig(
  name?: string,
): Promise<CadenceConfig | null> {
  logger.debug('getCadenceConfig', { name });
  const params: Record<string, unknown> = {};
  if (name !== undefined) params['p_cadence_name'] = name;

  const { data, error } = await supabase.rpc('mql_get_cadence_config', params);
  if (error) {
    logger.error('getCadenceConfig failed', { name, error });
    throw new Error(getErrorMessage(error));
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return null;
  return Array.isArray(data)
    ? (data[0] as CadenceConfig)
    : (data as CadenceConfig);
}

export async function updateCadenceConfig(
  name: string,
  schedule: CadenceSchedule,
  description?: string,
): Promise<void> {
  logger.debug('updateCadenceConfig', { name });
  const params: Record<string, unknown> = {
    p_cadence_name: name,
    p_schedule: schedule,
  };
  if (description !== undefined) params['p_description'] = description;

  const { error } = await supabase.rpc('mql_update_cadence_config', params);
  if (error) {
    logger.error('updateCadenceConfig failed', { name, error });
    throw new Error(getErrorMessage(error));
  }
}
