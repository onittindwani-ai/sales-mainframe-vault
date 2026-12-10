
/**
 * Safely converts any value to a number.
 * Handles null, undefined, empty strings, and non-numeric strings.
 */
export function safeNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return 0
    const num = Number(trimmed)
    return isNaN(num) ? 0 : num
  }
  const num = Number(value)
  return isNaN(num) ? 0 : num
}

/**
 * Formats a location name from city, state, country parts.
 */
export function formatLocationName(location: string): string {
  if (!location) return "Unknown Location"
  if (location.includes(',')) return location
  if (location.length <= 3 || location === 'USA') return `${location} (Global)`
  if (location.length > 3 && !location.includes(',')) return `${location}, Location`
  return location
}

/**
 * Normalizes a date to YYYY-MM-DD for consistency.
 */
export function normalizeDate(dateInput: string | Date): string {
  const date = new Date(dateInput)
  if (isNaN(date.getTime())) return ""
  return date.toISOString().split('T')[0]
}

/**
 * Calculates a rate safely (percentage).
 */
export function calculateRate(numerator: number, denominator: number): number {
  if (!denominator || denominator === 0) return 0
  return (numerator / denominator) * 100
}
