/**
 * Per-lead daily rate limit helpers.
 *
 * Calls:  max 2 per day per lead (scheduled + double-dial combined)
 * SMS:    max 1 initial outbound per day per lead (chatback replies are unlimited)
 */

/**
 * Returns true if the given ISO date string is from today (UTC calendar day).
 */
export function isSameDayUTC(isoDate: string | null | undefined): boolean {
  if (!isoDate) return false;
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getUTCFullYear() === now.getUTCFullYear() &&
    d.getUTCMonth() === now.getUTCMonth() &&
    d.getUTCDate() === now.getUTCDate()
  );
}

/**
 * Counts how many calls were initiated today (UTC) by inspecting
 * the `all_calls_sent_timestamps` field from the leads table.
 *
 * The field is stored as a TEXT column containing a JSON array:
 *   Array<{ label: string; timestamp: string }>
 *
 * Handles both the raw JSON string (as returned by the DB) and an
 * already-parsed array (legacy in-process representation).
 */
export function countCallsToday(
  timestampsRaw: string | string[] | null | undefined,
): number {
  if (!timestampsRaw) return 0;

  let arr: unknown[];
  try {
    arr = Array.isArray(timestampsRaw)
      ? (timestampsRaw as unknown[])
      : (JSON.parse(timestampsRaw as string) as unknown[]);
    if (!Array.isArray(arr)) return 0;
  } catch {
    return 0;
  }

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);

  return arr.filter((entry) => {
    const ts =
      typeof entry === 'object' && entry !== null
        ? (entry as { timestamp?: string }).timestamp
        : typeof entry === 'string'
          ? entry
          : null;
    if (!ts) return false;
    const d = new Date(ts);
    return !isNaN(d.getTime()) && d >= todayStart;
  }).length;
}
