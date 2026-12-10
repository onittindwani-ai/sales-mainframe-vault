import { BUSINESS_TIMEZONE } from '../config/business';

/**
 * Outreach Window: 10:00 AM - 6:00 PM business time (BUSINESS_TIMEZONE), Monday-Friday only.
 * Applies universally to ALL outbound communications - initial outreach,
 * chatback replies, follow-up cadences, calls, and booking confirmations.
 * No exceptions for any campaign type or lead type.
 */

// Returns the current business-time hour (0-23) and day of week (0=Sun…6=Sat).
function getBusinessHourAndDay(date: Date): { hour: number; dayOfWeek: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'short',
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);

  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? '';

  // hour12:false gives 0-23 in en-US. Some environments report midnight as '24' - normalise.
  const hour = parseInt(hourStr, 10) % 24;

  const dayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  const dayOfWeek = dayMap[weekdayStr] ?? 0;

  return { hour, dayOfWeek };
}

/**
 * Returns true if `now` falls within the outreach window:
 * 10:00 AM ≤ hour < 18:00 (6 PM), Monday-Friday, business time.
 */
export function isWithinSmsWindow(now: Date = new Date()): boolean {
  const { hour, dayOfWeek } = getBusinessHourAndDay(now);
  if (dayOfWeek === 0 || dayOfWeek === 6) return false;
  return hour >= 10 && hour < 18;
}

/**
 * Call window: CALL_WINDOW_START_HOUR to CALL_WINDOW_END_HOUR business time (default 8 to 20), Mon-Fri.
 * Check the calling rules where your leads live before widening it.
 */
export function isWithinCallWindow(now: Date = new Date()): boolean {
  const { hour, dayOfWeek } = getBusinessHourAndDay(now);
  if (dayOfWeek === 0 || dayOfWeek === 6) return false;
  const start = Number(process.env.CALL_WINDOW_START_HOUR ?? 8);
  const end = Number(process.env.CALL_WINDOW_END_HOUR ?? 20);
  return hour >= start && hour < end;
}

/**
 * Returns a human-readable description of the current business-time context,
 * useful for log messages.
 */
export function localTimeLabel(now: Date = new Date()): string {
  return now.toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}
