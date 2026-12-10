/**
 * AI Data Assistant: Gemini chat with read-only SQL tool.
 * Schema context, system prompt, tool declaration, and API key fallback.
 */

import { GoogleGenAI, Type } from "@google/genai"
import * as fs from "fs"
import * as path from "path"

/** Gemini 3 Flash (official model ID) */
const MODEL = "gemini-3-flash-preview"

/** Compact schema: table_name (col1, col2, ...) for each table. */
function getSchemaString(): string {
  const schemaPath = path.join(process.cwd(), "Context", "Database Schema.txt")
  try {
    const raw = fs.readFileSync(schemaPath, "utf-8")
    const tables = JSON.parse(raw) as Array<{ table_name: string; columns: string }>
    return tables
      .map((t) => `${t.table_name} (${t.columns.split("|").map((c) => c.trim()).join(", ")})`)
      .join("\n")
  } catch {
    // Fallback: minimal schema for leads and analytics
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
export function getSchemaForPrompt(): string {
  if (!cachedSchema) cachedSchema = getSchemaString()
  return cachedSchema
}

export function getGeminiApiKeys(): string[] {
  const keys: string[] = []
  const primary = process.env.GEMINI_API_KEY?.trim()
  if (primary) keys.push(primary)
  for (let i = 2; i <= 5; i++) {
    const k = process.env[`GEMINI_API_KEY_${i}`]?.trim()
    if (k) keys.push(k)
  }
  return keys
}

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

export function getToolDeclaration() {
  return {
    name: "run_read_only_query",
    description: "Execute a single read-only SQL SELECT query against the database. Use this to answer questions about leads, appointments, calls, emails, SMS, and analytics. The query must be a single SELECT statement.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "A single PostgreSQL SELECT query. No INSERT/UPDATE/DELETE. Use double quotes for column names with spaces (e.g. \"cost in cents\").",
        },
      },
      required: ["query"],
    },
  }
}

export interface ChatMessage {
  role: "user" | "model"
  parts: Array<{
    text?: string
    functionCall?: { name: string; args: Record<string, unknown> }
    /** Required for Gemini 3 when sending back functionCall parts in history */
    thoughtSignature?: string
    functionResponse?: { name: string; response: unknown }
  }>
}

/** Run one generateContent call. Returns response with optional functionCall or text. */
export async function generateWithTools(
  apiKey: string,
  systemInstruction: string,
  contents: ChatMessage[],
  toolDeclaration: ReturnType<typeof getToolDeclaration>
): Promise<{
  text?: string
  functionCall?: { name: string; args: Record<string, unknown> }
  /** Must be sent back with the functionCall part for Gemini 3 tool calls */
  thoughtSignature?: string
  error?: string
}> {
  const client = new GoogleGenAI({ apiKey })
  const contentsForApi = contents.map((m) => ({
    role: m.role === "model" ? "model" : "user",
    parts: m.parts.map((p) => {
      if (p.text !== undefined) return { text: p.text }
      if (p.functionCall) {
        const part: { functionCall: { name: string; args: Record<string, unknown> }; thoughtSignature?: string } = {
          functionCall: p.functionCall,
        }
        if (p.thoughtSignature !== undefined) part.thoughtSignature = p.thoughtSignature
        return part
      }
      if (p.functionResponse) return { functionResponse: p.functionResponse }
      return { text: "" }
    }),
  }))

  const response = await client.models.generateContent({
    model: MODEL,
    contents: contentsForApi,
    config: {
      systemInstruction,
      tools: [{ functionDeclarations: [toolDeclaration] }],
      maxOutputTokens: 1024,
    },
  })

  const candidate = response.candidates?.[0]
  if (!candidate) {
    const fb = response.promptFeedback
    return { error: fb?.blockReasonMessage || "No response from model" }
  }

  const part = candidate.content?.parts?.[0]
  if (!part) return { error: "Empty response" }

  if (part.functionCall) {
    return {
      functionCall: {
        name: part.functionCall.name || "run_read_only_query",
        args: (part.functionCall.args as Record<string, unknown>) || {},
      },
      thoughtSignature: part.thoughtSignature,
    }
  }

  const text = part.text ?? response.text ?? ""
  return { text: text.trim() || undefined }
}
