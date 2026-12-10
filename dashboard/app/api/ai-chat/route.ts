import { NextResponse } from "next/server"
import { runAIChatAgent } from "@/lib/ai-chat-openai"

export const maxDuration = 60

export async function POST(req: Request) {
  const apiKey = process.env.OPENAI_API_KEY?.trim()
  if (!apiKey) {
    return NextResponse.json(
      { error: "API key not configured. Add OPENAI_API_KEY to your environment." },
      { status: 503 }
    )
  }

  let body: { messages?: Array<{ role: string; content: string }> }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const messages = body.messages
  if (!Array.isArray(messages)) {
    return NextResponse.json({ error: "messages array required" }, { status: 400 })
  }

  const normalized: Array<{ role: "user" | "assistant"; content: string }> = []
  for (const m of messages) {
    const role = m.role === "user" || m.role === "assistant" ? m.role : null
    const content = typeof m.content === "string" ? m.content : ""
    if (role && content.trim()) normalized.push({ role, content })
  }

  const result = await runAIChatAgent(apiKey, normalized)

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: 200 })
  }

  return NextResponse.json({ content: result.content })
}
