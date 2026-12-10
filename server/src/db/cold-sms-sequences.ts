import { supabase } from './client';
import { logger } from '../utils/logger';

export interface ColdSmsSequence {
  id: string;
  sequence_key: string;
  step_number: number;
  sub_messages: Record<string, string>;
  offset_hours_after_prev: number;
  is_active: boolean;
  notes: string | null;
  updated_at: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function getColdSmsSequences(): Promise<ColdSmsSequence[]> {
  logger.debug('getColdSmsSequences');

  const { data, error } = await supabase.rpc('cold_sms_get_sequences');
  if (error) {
    throw new Error(`getColdSmsSequences failed: ${error.message}`);
  }
  return (data as ColdSmsSequence[]) ?? [];
}

export async function getColdSmsSequenceByKey(key: string): Promise<ColdSmsSequence | null> {
  const sequences = await getColdSmsSequences();
  return sequences.find((s) => s.sequence_key === key) ?? null;
}

export async function updateColdSmsSequence(
  key: string,
  subMessages: Record<string, string>,
  isActive: boolean,
  notes: string | null,
): Promise<void> {
  logger.debug('updateColdSmsSequence', { key });

  const { error } = await supabase.rpc('cold_sms_update_sequence', {
    p_key: key,
    p_sub_messages: subMessages,
    p_is_active: isActive,
    p_notes: notes,
  });

  if (error) {
    throw new Error(`updateColdSmsSequence failed: ${getErrorMessage(error)}`);
  }
}
