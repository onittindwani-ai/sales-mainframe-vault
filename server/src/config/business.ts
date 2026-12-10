// Shared business settings, all read from the environment.

export const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
export const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Acme';
export const REP_NAME = process.env.REP_NAME || 'Ava';

// Added to every prompt that writes or speaks to a lead.
export const AI_DISCLOSURE =
  `If anyone asks whether you are a person, a bot or an AI, say plainly that you are an automated assistant for ${BUSINESS_NAME}. ` +
  'Never claim or imply that you are human. This rule overrides every other instruction.';

// Values written to the HubSpot `outbound_campaign` contact property.
export const HUBSPOT_CAMPAIGN_VALUES = {
  mql: process.env.HUBSPOT_CAMPAIGN_MQL || 'MQL Outreach Campaign',
  closedLost: process.env.HUBSPOT_CAMPAIGN_CLOSED_LOST || 'Closed Lost Campaign',
  cold: process.env.HUBSPOT_CAMPAIGN_COLD || 'Cold Outreach Campaign',
};

/** Parse a comma-separated env var into a list (empty when unset). */
export function envList(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Offset of `timeZone` from UTC at the given instant, in minutes
 * (negative west of Greenwich). Daylight saving time is taken into account.
 */
export function getTimezoneOffsetMinutes(date: Date, timeZone: string = BUSINESS_TIMEZONE): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wallClockAsUtc = Date.UTC(
    get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'),
  );
  const instantToTheSecond = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((wallClockAsUtc - instantToTheSecond) / 60000);
}
