import axios from 'axios';
import { logger } from '../utils/logger';

const V2_BASE = 'https://availability.example.com/v2/availability/readable';
const V1_BASE = 'https://availability.example.com/v1/availability/readable';
const REQUEST_TIMEOUT_MS = 10000;

export interface AvailabilityResponse {
  availability_data: string;
}

function extractReadableText(data: unknown): string {
  if (typeof data === 'string') {
    return data;
  }
  // Handle array - try each item
  if (Array.isArray(data)) {
    for (const item of data) {
      const text = extractReadableText(item);
      if (text) return text;
    }
    return '';
  }
  if (data !== null && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    // Direct readable field
    if (typeof obj['readable'] === 'string' && obj['readable']) {
      return obj['readable'];
    }
    // Array-like object with numeric keys (e.g. axios parses some responses this way)
    const keys = Object.keys(obj);
    if (keys.length > 0 && keys.every(k => /^\d+$/.test(k))) {
      const joined = keys.map(k => obj[k]).join('');
      if (typeof joined === 'string' && joined) return joined;
    }
    // Try any string value
    for (const val of Object.values(obj)) {
      if (typeof val === 'string' && val.length > 10) return val;
    }
  }
  return '';
}

/**
 * Remove slots at 7 PM or later from the readable availability string.
 * HubSpot meeting links only allow bookings up to 6 PM - offering later slots
 * causes "Start time must be contained in availability settings" booking errors.
 */
function filterSlotsTo6PM(text: string): string {
  // Matches English-word PM times >= 7 PM: "Seven PM", "Seven Thirty PM", "Eight PM", etc.
  const isEveningSlot = (slot: string): boolean =>
    /^(Seven|Eight|Nine|Ten|Eleven)(\s+(Thirty|Fifteen|Forty\s*Five))?\s+PM$/i.test(slot.trim());

  return text
    .split('\n')
    .map(line => {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) return line; // blank line or non-slot line
      const dayPart  = line.slice(0, colonIdx);
      const slotsPart = line.slice(colonIdx + 1);
      const filtered = slotsPart
        .split(',')
        .map(s => s.trim())
        .filter(s => s && !isEveningSlot(s));
      if (filtered.length === 0) return ''; // all slots were evening - drop the day
      return `${dayPart}: ${filtered.join(', ')}`;
    })
    .filter(line => line.trim() !== '')
    .join('\n');
}

/**
 * @deprecated Disabled - availability now fetched from cal.com via fetchCalComAvailability in services/cal-com.ts.
 * Kept in place to avoid breaking any remaining callers during transition.
 */
export async function fetchAvailability(_email?: string | null): Promise<string> {
  return '';
}

