/**
 * AI Chat: OpenAI agent with tool loop and optional streaming.
 * Uses OPENAI_TOOLS and TOOL_TO_RPC from ai-tools-registry.
 */

import { supabase } from "@/lib/supabase"
import {
  AI_SYSTEM_PROMPT,
  getCurrentDateForPrompt,
  OPENAI_TOOLS,
  TOOL_TO_RPC,
  toolArgsToRpcParams,
} from "@/lib/ai-tools-registry"

const MODEL = "gpt-4o-mini"
const MAX_TOOL_LOOPS = 5

export type ChatMessage = { role: "user" | "assistant"; content: string }

async function executeTool(
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown> | string> {
  // Server-side current date: no DB call, so the model always has the correct date for "last 7 days", "this month", etc.
  if (toolName === "get_current_date") {
    const today = getCurrentDateForPrompt()
    return { date: today, iso: today, message: `Today's date is ${today}. Use it to compute start_date and end_date for other tools.` }
  }

  const rpcName = TOOL_TO_RPC[toolName]
  if (!rpcName) return { error: `Unknown tool: ${toolName}` }

  const params = toolArgsToRpcParams(toolName, args)

  try {
    const { data, error } = await supabase.rpc(rpcName, params as Record<string, unknown>)
    if (error) return { error: error.message }
    return data != null ? (typeof data === "object" ? (data as Record<string, unknown>) : { result: data }) : {}
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { error: msg }
  }
}

/**
 * Run the agent: messages in, tool loop until text reply, return final content or error.
 */
export async function runAIChatAgent(
  apiKey: string,
  messages: ChatMessage[]
): Promise<{ content: string } | { error: string }> {
  type ToolMessage = { role: "tool"; tool_call_id: string; content: string }
  const openaiMessages: Array<
    | { role: "system" | "user"; content: string }
    | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
    | ToolMessage
  > = [
    {
      role: "system",
      content: `${AI_SYSTEM_PROMPT}\n\nToday's date (use for all relative date ranges): ${getCurrentDateForPrompt()}`,
    },
  ]

  for (const m of messages) {
    if (m.role === "user") openaiMessages.push({ role: "user", content: m.content })
    else openaiMessages.push({ role: "assistant", content: m.content })
  }

  let loop = 0
  while (loop < MAX_TOOL_LOOPS) {
    const body: Record<string, unknown> = {
      model: MODEL,
      messages: openaiMessages,
      tools: OPENAI_TOOLS,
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
            name: tc.function?.name ?? "",
            arguments: tc.function?.arguments ?? "{}",
          },
        })),
      })

      for (const tc of choice.tool_calls) {
        const name = tc.function?.name ?? ""
        let args: Record<string, unknown> = {}
        try {
          args = JSON.parse(tc.function?.arguments ?? "{}") as Record<string, unknown>
        } catch {
          // ignore
        }
        const result = await executeTool(name, args)
        const content = typeof result === "string" ? result : JSON.stringify(result)
        openaiMessages.push({ role: "tool", tool_call_id: tc.id, content })
      }
      loop++
      continue
    }

    const text = choice.content?.trim()
    if (text) return { content: text }
    return { error: "OpenAI: Empty text response" }
  }

  return { error: "OpenAI: Too many tool loops" }
}
