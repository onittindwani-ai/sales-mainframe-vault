// Service-level settings. Zone, brand and persona come from the shared config.
import { BUSINESS_NAME, BUSINESS_TIMEZONE, REP_NAME, getTimezoneOffsetMinutes } from '../config/business';

export { BUSINESS_NAME, BUSINESS_TIMEZONE, REP_NAME };

/** Segment label passed to prompt templates and call context. */
export const LEAD_SEGMENT = process.env.LEAD_SEGMENT || 'general';

/** Who counts as a qualified lead, as used by the qualification rule in reply prompts. */
export const TARGET_SEGMENT = process.env.TARGET_SEGMENT || '{target_segment}';

/** Offset of the business time zone from UTC, in ms, at the given instant. */
function zoneOffsetMs(date: Date): number {
  return getTimezoneOffsetMinutes(date) * 60_000;
}

/** Convert a wall-clock time in the business time zone to UTC ms (DST aware). */
export function zonedTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  const wallClockMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const firstGuess = wallClockMs - zoneOffsetMs(new Date(wallClockMs));
  return wallClockMs - zoneOffsetMs(new Date(firstGuess));
}

/** UTC offset of the business time zone as "+HH:MM" or "-HH:MM". */
export function utcOffsetString(date: Date = new Date()): string {
  const totalMinutes = Math.round(zoneOffsetMs(date) / 60_000);
  const sign = totalMinutes < 0 ? '-' : '+';
  const abs = Math.abs(totalMinutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, '0');
  const minutes = String(abs % 60).padStart(2, '0');
  return `${sign}${hours}:${minutes}`;
}

/** Short zone name for customer-facing text, e.g. the abbreviation in force on that date. */
export function timeZoneLabel(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    timeZoneName: 'short',
  }).formatToParts(date);
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? BUSINESS_TIMEZONE;
}
