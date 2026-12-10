"use client"

import React, { useState, useRef, useEffect } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Sparkles, X, Send, Plus } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

const SUGGESTIONS = [
  "How many appointments in the last 7 days?",
  "Give me a pipeline breakdown for this month.",
]

export type ChatMessage = { role: "user" | "assistant"; content: string }

interface AIChatbotModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AIChatbotModal({ open, onOpenChange }: AIChatbotModalProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setError(null)
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [open])

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages, isLoading])

  const sendMessage = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || isLoading) return

    const userMessage: ChatMessage = { role: "user", content: trimmed }
    setMessages((prev) => [...prev, userMessage])
    setInput("")
    setIsLoading(true)
    setError(null)

    try {
      const res = await fetch("/api/ai-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [...messages, userMessage].map((m) => ({
            role: m.role,
            content: m.content,
          })),
        }),
      })

      const data = await res.json()

      if (!res.ok) {
        setError(data?.error ?? "Request failed")
        setIsLoading(false)
        return
      }

      if (data.error) {
        setError(data.error)
        setIsLoading(false)
        return
      }

      const content = typeof data.content === "string" ? data.content : ""
      setMessages((prev) => [...prev, { role: "assistant", content }])
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error")
    } finally {
      setIsLoading(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    sendMessage(input)
  }

  const handleSuggestion = (text: string) => {
    sendMessage(text)
  }

  const isEmpty = messages.length === 0
  const canSend = input.trim().length > 0 && !isLoading

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-0 overflow-hidden border-0 bg-white p-0 shadow-xl sm:rounded-xl [&>button]:hidden"
      >
        <DialogTitle className="sr-only">AI Prompt Assistant</DialogTitle>

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200/60 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100">
              <Sparkles className="h-4 w-4 text-slate-600" />
            </div>
            <span className="text-base font-semibold text-slate-900">
              AI Prompt Assistant
            </span>
          </div>
          <DialogClose asChild>
            <button
              type="button"
              aria-label="Close"
              className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </DialogClose>
        </div>

        {/* Content: empty state or messages */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
        >
          {isEmpty && !isLoading ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100">
                <Sparkles className="h-8 w-8 text-slate-600" />
              </div>
              <h2 className="text-lg font-semibold text-slate-900">
                AI Prompt Assistant
              </h2>
              <p className="mt-2 max-w-sm text-sm text-slate-500">
                Get help with your sales and outreach data. Ask about leads,
                appointments, campaigns, and analytics.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4 p-4">
              {messages.map((m, i) => (
                <div
                  key={i}
                  className={cn(
                    "flex w-full gap-2",
                    m.role === "user" ? "justify-end" : "justify-start"
                  )}
                >
                  {m.role === "assistant" && (
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100">
                      <Sparkles className="h-4 w-4 text-slate-600" />
                    </div>
                  )}
                  <div
                    className={cn(
                      "max-w-[85%] rounded-lg px-3 py-2 text-sm",
                      m.role === "user"
                        ? "rounded-tr-none bg-slate-100 text-slate-900"
                        : "rounded-tl-none border border-slate-200/80 bg-white text-slate-800"
                    )}
                  >
                    {m.role === "assistant" ? (
                      <div className="prose prose-sm max-w-none break-words prose-p:my-1 prose-ul:my-1 prose-li:my-0">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {m.content}
                        </ReactMarkdown>
                      </div>
                    ) : (
                      <span className="whitespace-pre-wrap break-words">
                        {m.content}
                      </span>
                    )}
                  </div>
                  {m.role === "user" && (
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200">
                      <span className="text-xs font-medium text-slate-600">
                        U
                      </span>
                    </div>
                  )}
                </div>
              ))}
              {isLoading && (
                <div className="flex w-full justify-start gap-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100">
                    <Sparkles className="h-4 w-4 text-slate-600" />
                  </div>
                  <div className="flex items-center gap-1 rounded-lg rounded-tl-none border border-slate-200/80 bg-white px-3 py-2">
                    <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.3s]" />
                    <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.15s]" />
                    <span className="inline-block h-2 w-2 animate-bounce rounded-full bg-slate-400" />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer: suggestions + input */}
        <div className="shrink-0 border-t border-slate-200/60 p-4">
          {error && (
            <p className="mb-2 text-sm text-red-600">{error}</p>
          )}
          <div className="flex flex-col gap-3">
            <div className="flex flex-row flex-nowrap gap-2">
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-900"
                  onClick={() => handleSuggestion(s)}
                  disabled={isLoading}
                >
                  {s}
                </Button>
              ))}
            </div>
            <form onSubmit={handleSubmit} className="flex gap-2">
              <button
                type="button"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-50"
                aria-label="Add attachment"
              >
                <Plus className="h-5 w-5" />
              </button>
              <Input
                ref={inputRef}
                type="text"
                placeholder="What would you like to know?"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={isLoading}
                className="min-w-0 flex-1 rounded-lg border-slate-200 bg-white"
              />
              <Button
                type="submit"
                size="icon"
                disabled={!canSend}
                className="h-10 w-10 shrink-0 rounded-lg bg-slate-800 text-white hover:bg-slate-900 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                <span className="sr-only">Send</span>
              </Button>
            </form>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
