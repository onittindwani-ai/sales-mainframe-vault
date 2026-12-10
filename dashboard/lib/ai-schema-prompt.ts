/**
 * Database schema and system prompt for the AI Data Assistant.
 * Used so the AI has full context of the database every time (OpenAI chat).
 */

import * as fs from "fs"
import * as path from "path"

const SCHEMA_PATH = path.join(process.cwd(), "Context", "Database Schema.txt")

function getSchemaString(): string {
  try {
    const raw = fs.readFileSync(SCHEMA_PATH, "utf-8")
    const tables = JSON.parse(raw) as Array<{ table_name: string; columns: string }>
    return tables
      .map((t) => `${t.table_name} (${t.columns.split("|").map((c) => c.trim()).join(", ")})`)
      .join("\n")
  } catch {
    return [
      "leads (id, created_at, created_at_date, status, contact_name, company_name, email, phone, appointment_booked_for, appointment_booked_for_hubspot_tz, leadlist_used, ...)",
      "call_analytics (id, created_at_date, calls_sent, appointments_booked, cost in cents, duration in minutes, ...)",
      "calls_data (id, created_at, lead_id, call_status, total_duration_seconds, cost_to_show_in_cents, actual_cost_in_cents, combined_cost_cents, ...)",
      "email_analytics (id, created_at_date, emails_sent, email_meetings_booked, opened, replied, ...)",
      "sms_analytics (id, created_at_date, messages_sent, appointments_booked, messages_replied_to, ...)",
    ].join("\n")
  }
}

let cachedSchema: string | null = null

/** Returns the database schema string for the AI prompt. Reads Context/Database Schema.txt. */
export function getSchemaForPrompt(): string {
  if (!cachedSchema) cachedSchema = getSchemaString()
  return cachedSchema
}

/** Builds the system prompt with schema and rules for the analytics assistant. */
export function buildSystemPrompt(schema: string): string {
  return `You are an analytics assistant for a sales/outreach database. Answer the user's question using only the provided schema and the run_read_only_query tool. Never make up data.

Database schema (PostgreSQL; column names may contain spaces, use double quotes if needed):
${schema}

Important: Date columns often include created_at, created_at_date, updated_at, appointment_booked_for, appointment_booked_for_hubspot_tz. "Appointments" usually means leads with appointment_booked_for or appointment_booked_for_hubspot_tz set, or counts from call_analytics/email_analytics/sms_analytics appointments_booked columns. For "this week" use date ranges (e.g. created_at_date >= current_date - interval '7 days').

Rules:
1. Only use the run_read_only_query tool to run a single SELECT query. Generate valid PostgreSQL.
2. Prefer COUNT, SUM, and date filters. Keep queries efficient.
3. After you get the query result, summarize the answer in 1-3 short sentences with the key numbers.`
}
