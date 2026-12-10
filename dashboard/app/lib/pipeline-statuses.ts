// =============================================================================
// Lead status: 6 display-only statuses. DB can have messy comma-separated
// values; we derive a single clean status by priority for the front end.
// =============================================================================

/** The only statuses we show on the front end (in order of display priority). Replied has been removed; leads with "replied" in status are treated as contacted. */
export const DISPLAY_STATUSES = [
  "appointment booked",
  "offer rejected",
  "interested",
  "voicemail",
  "contacted",
] as const

export type DisplayStatus = (typeof DISPLAY_STATUSES)[number]

/** Used for filter dropdown and labels. */
export const PIPELINE_STATUSES = [...DISPLAY_STATUSES] as const

export type PipelineStatus = (typeof PIPELINE_STATUSES)[number]

export const STATUS_LABELS: Record<string, string> = {
  "appointment booked": "Appointment Booked",
  "offer rejected": "Offer Rejected",
  interested: "Interested",
  voicemail: "Voicemail",
  contacted: "Contacted",
}

const STATUS_COLOR_CLASSES: Record<string, string> = {
  "appointment booked": "bg-violet-50 text-violet-700",
  "offer rejected": "bg-slate-100 text-slate-700",
  interested: "bg-emerald-50 text-emerald-700",
  voicemail: "bg-amber-50 text-amber-700",
  contacted: "bg-blue-50 text-blue-700",
}

function normalizePart(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
}

/** Returns true if the normalized text contains all of the given words (substrings). */
function containsAll(normalized: string, words: string[]): boolean {
  return words.every((w) => normalized.includes(w))
}

/** Returns true if the normalized text contains any of the given words. */
function containsAny(normalized: string, words: string[]): boolean {
  return words.some((w) => normalized.includes(w))
}

/**
 * Derive a single display status from messy DB value. One status per lead, by priority.
 * Replied is no longer a stage; leads with "replied" in status fall through to contacted.
 */
export function getDisplayStatus(raw?: string | null): DisplayStatus {
  if (!raw || !String(raw).trim()) return "contacted"
  const parts = String(raw)
    .split(",")
    .map((p) => normalizePart(p))
    .filter(Boolean)
  if (parts.length === 0) return "contacted"
  const combined = " " + parts.join(" ") + " "
  // 1) Appointment Booked
  if (containsAll(combined, ["appointment", "booked"]) || combined.includes("appointment booked")) return "appointment booked"
  if (combined.includes("booked") && !combined.includes("rejected")) return "appointment booked"
  // 2) Offer Rejected
  if (containsAny(combined, ["offer rejected", "offerrejected"]) || (combined.includes("rejected") && combined.includes("offer"))) return "offer rejected"
  if (combined.includes("rejected")) return "offer rejected"
  // 3) Interested
  if (containsAny(combined, ["interested"])) return "interested"
  // 4) Voicemail
  if (containsAny(combined, ["voicemail"])) return "voicemail"
  // 5) Contacted (includes former "replied" and sequence/sent/initiated)
  if (containsAny(combined, ["email sequence", "emailsequence", "sms sequence", "smssequence", "first sms", "second sms", "third sms", "call initiated", "callinitiated", "sms sent", "email sent", "contacted", "replied"])) return "contacted"
  if (combined.includes("sequence") && (combined.includes("started") || combined.includes("initiated"))) return "contacted"
  if (combined.includes("sms") && combined.includes("sent")) return "contacted"
  if (combined.includes("call") && combined.includes("initiated")) return "contacted"
  return "contacted"
}

/** Label for display (use with getDisplayStatus for lead status). */
export function getDisplayStatusLabel(raw?: string | null): string {
  const key = getDisplayStatus(raw)
  return STATUS_LABELS[key] ?? "Contacted"
}

export const getStatusColorClass = (status?: string | null) => {
  if (!status) return "bg-slate-100 text-slate-700"
  const key = getDisplayStatus(status)
  return STATUS_COLOR_CLASSES[key] ?? "bg-slate-100 text-slate-700"
}

/** For filter dropdown options only. */
export const getStatusLabel = (status?: string | null) => {
  if (!status) return "All Statuses"
  const key = status.trim().toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ")
  return STATUS_LABELS[key] ?? status
}
