/**
 * AI Data Assistant: OpenAI (ChatGPT) chat with read-only SQL tool.
 * Uses database schema from Context/Database Schema.txt for full context.
 */

import { getSchemaForPrompt, buildSystemPrompt } from "@/lib/ai-schema-prompt"

const MODEL = "gpt-4o-mini"

const OPENAI_TOOL = {
  type: "function" as const,
  function: {
    name: "run_read_only_query",
    description:
      "Execute a single read-only SQL SELECT query against the database. Use this to answer questions about leads, appointments, calls, emails, SMS, and analytics. The query must be a single SELECT statement.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            'A single PostgreSQL SELECT query. No INSERT/UPDATE/DELETE. Use double quotes for column names with spaces (e.g. "cost in cents").',
        },
      },
      required: ["query"],
    },
  },
}

export type OpenAIMessage = { role: "user" | "assistant" | "system"; content: string }

/** Run chat with tool loop. executeTool(name, args) returns JSON-serializable object. */
export async function runOpenAIChatWithTools(
  apiKey: string,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
): Promise<{ reply: string } | { error: string }> {
  const schema = getSchemaForPrompt()
  const systemPrompt = buildSystemPrompt(schema)

  const openaiMessages: Array<
    | { role: "system"; content: string }
    | { role: "user"; content: string }
    | { role: "assistant"; content: string }
    | { role: "assistant"; content: null; tool_calls: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
    | { role: "tool"; tool_call_id: string; content: string }
  > = [{ role: "system", content: systemPrompt }]

  for (const m of messages) {
    if (m.role === "user") openaiMessages.push({ role: "user", content: m.content })
    else openaiMessages.push({ role: "assistant", content: m.content })
  }

  const maxLoops = 5
  let loop = 0

  while (loop < maxLoops) {
    const body: Record<string, unknown> = {
      model: MODEL,
      messages: openaiMessages,
      tools: [OPENAI_TOOL],
      tool_choice: "auto",
      max_tokens: 1024,
    }

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      const errBody = await res.text()
      let errMsg: string
      try {
        const j = JSON.parse(errBody)
        errMsg = j.error?.message || errBody || res.statusText
      } catch {
        errMsg = errBody || res.statusText
      }
      return { error: `OpenAI: ${errMsg}` }
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          role?: string
          content?: string | null
          tool_calls?: Array<{
            id: string
            type: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
    }

    const choice = data.choices?.[0]?.message
    if (!choice) return { error: "OpenAI: No response" }

    if (choice.tool_calls && choice.tool_calls.length > 0) {
      openaiMessages.push({
        role: "assistant",
        content: null,
        tool_calls: choice.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.function?.name ?? "run_read_only_query",
            arguments: tc.function?.arguments ?? "{}",
          },
        })),
      })

      for (const tc of choice.tool_calls) {
        const name = tc.function?.name ?? "run_read_only_query"
        let args: Record<string, unknown> = {}
        try {
          args = JSON.parse(tc.function?.arguments ?? "{}") as Record<string, unknown>
        } catch {
          // ignore
        }
        const result = await executeTool(name, args)
        openaiMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: typeof result === "string" ? result : JSON.stringify(result),
        })
      }
      loop++
      continue
    }

    const text = choice.content?.trim()
    if (text) return { reply: text }
    return { error: "OpenAI: Empty text response" }
  }

  return { error: "OpenAI: Too many tool loops" }
}

export function getOpenAIApiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null
}
