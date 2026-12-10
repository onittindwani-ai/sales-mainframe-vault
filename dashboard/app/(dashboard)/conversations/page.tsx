"use client"

import * as React from "react"
import {
  MessageSquare,
  Search,
  Trash2,
  Phone,
  Mail,
  Clock,
  ChevronDown,
  ExternalLink,
} from "lucide-react"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  getConversations,
  getConversationById,
  ConversationData,
  deleteConversation,
} from "@/app/actions/conversations"

type LeadTypeFilter = "all" | "mql" | "cold"

const LEAD_TYPE_OPTIONS: { value: LeadTypeFilter; label: string }[] = [
  { value: "all", label: "All Campaigns" },
  { value: "mql", label: "MQL" },
  { value: "cold", label: "Cold" },
]

function getCampaignTypeBadge(leadType: string | null | undefined) {
  if (leadType === "mql" || leadType === "mqlHubspotList") {
    return (
      <span className="inline-block text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200">
        MQL
      </span>
    )
  }
  if (leadType === "cold") {
    return (
      <span className="inline-block text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-700 border border-orange-200">
        Cold
      </span>
    )
  }
  return null
}
import { getLeadDetails } from "@/app/actions/sales-pipeline"
import { useParams, useSearchParams, useRouter, usePathname } from "next/navigation"
import { cn } from "@/lib/utils"
import { DashboardHeader } from "@/components/dashboard-header"
import { PIPELINE_STATUSES, getStatusLabel, getStatusColorClass, getDisplayStatusLabel } from "@/app/lib/pipeline-statuses"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

// Parses call transcript into Agent / User messages for chat-style display
function parseCallTranscript(transcript: string | null | undefined): { id: string; text: string; from: "agent" | "user" }[] {
  if (!transcript || !transcript.trim()) return []
  const lines = transcript.split(/\n/).map((l) => l.trim()).filter(Boolean)
    .filter(l => !l.startsWith("MESSAGE_ROLE_TOOL_CALL") && !l.startsWith("MESSAGE_ROLE_TOOL_RESULT"))
  const messages: { id: string; text: string; from: "agent" | "user" }[] = []
  let index = 0
  for (const line of lines) {
    const agentMatch = /^(Agent|AI|Assistant):\s*(.*)/i.exec(line)
    const userMatch = /^(User|Human|Caller):\s*(.*)/i.exec(line)
    if (agentMatch) {
      messages.push({ id: `a-${index}`, text: agentMatch[2] || "", from: "agent" })
      index++
    } else if (userMatch) {
      messages.push({ id: `u-${index}`, text: userMatch[2] || "", from: "user" })
      index++
    } else if (messages.length > 0 && line) {
      messages[messages.length - 1].text += "\n" + line
    } else if (line) {
      messages.push({ id: `a-${index}`, text: line, from: "agent" })
      index++
    }
  }
  return messages.filter((m) => m.text.length > 0)
}

function CallTranscriptChat({ transcript }: { transcript: string | null | undefined }) {
  const messages = React.useMemo(() => parseCallTranscript(transcript), [transcript])
  if (messages.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-6 min-h-[120px] flex items-center justify-center">
        <p className="text-sm text-slate-500">No transcript available.</p>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {messages.map((msg) => (
        <div
          key={msg.id}
          className={cn("flex w-full", msg.from === "agent" ? "justify-end" : "justify-start")}
        >
          <div
            className={cn(
              "max-w-[85%] rounded-2xl px-4 py-2.5 text-[14px] leading-relaxed shadow-sm",
              msg.from === "agent"
                ? "bg-slate-900 text-white rounded-br-md"
                : "bg-white text-slate-800 border border-slate-200 rounded-bl-md"
            )}
          >
            <span className="text-[11px] font-semibold uppercase tracking-wide opacity-80 block mb-1">
              {msg.from === "agent" ? "Agent" : "User"}
            </span>
            <p className="whitespace-pre-wrap">{msg.text}</p>
          </div>
        </div>
      ))}
    </div>
  )
}

// Parses email/SMS content with "Sent:" and "Received:" blocks into chat-style items
function parseSentReceivedBlocks(text: string | null | undefined): { direction: "sent" | "received"; body: string }[] {
  if (!text || !text.trim()) return []
  let raw = text.trim()
  // Strip leading "sms:" or "sms:\n" for SMS content
  raw = raw.replace(/^sms:\s*\n*/i, "").trim()
  const blocks: { direction: "sent" | "received"; body: string }[] = []
  const regex = /(Sent|Received):\s*([\s\S]*?)(?=\s*(?:Sent|Received):\s*|$)/gi
  let m: RegExpExecArray | null
  while ((m = regex.exec(raw)) !== null) {
    const direction = (m[1]?.toLowerCase() ?? "sent") as "sent" | "received"
    const body = (m[2] ?? "").trim()
    if (body) blocks.push({ direction, body })
  }
  return blocks
}

function EmailSmsBubbles({
  blocks,
  emptyLabel,
  variant = "email",
}: {
  blocks: { direction: "sent" | "received"; body: string }[]
  emptyLabel: string
  variant?: "email" | "sms"
}) {
  if (blocks.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-slate-50/50 p-8 min-h-[120px] flex items-center justify-center">
        <p className="text-sm text-slate-500">{emptyLabel}</p>
      </div>
    )
  }
  return (
    <div className="space-y-4">
      {blocks.map((b, i) => {
        const isSent = b.direction === "sent"
        const subjectMatch = b.body.match(/^(Re:\s*[^\n]+)/i)
        const subject = subjectMatch ? subjectMatch[1] : null
        const bodyText = subject ? b.body.slice(subject.length).trim() : b.body
        return (
          <div
            key={i}
            className={cn("flex w-full", isSent ? "justify-end" : "justify-start")}
          >
            <div
              className={cn(
                "max-w-[90%] sm:max-w-[85%] rounded-2xl px-5 py-3.5 text-[14px] leading-relaxed shadow-sm border",
                isSent
                  ? "bg-slate-900 text-white border-slate-800 rounded-br-md"
                  : "bg-white text-slate-800 border-slate-200 rounded-bl-md"
              )}
            >
              <span
                className={cn(
                  "text-[11px] font-semibold uppercase tracking-wide block mb-1.5",
                  isSent ? "text-slate-300" : "text-slate-500"
                )}
              >
                {isSent ? "Sent" : "Received"}
              </span>
              {subject && (
                <p
                  className={cn(
                    "text-[12px] font-medium pb-2 mb-2 border-b",
                    isSent ? "border-white/20 text-slate-200" : "border-slate-200 text-slate-600"
                  )}
                >
                  {subject}
                </p>
              )}
              <p className="whitespace-pre-wrap">{bodyText || b.body}</p>
            </div>
          </div>
        )
      })}
    </div>
  )
}

const CONV_PAGE_SIZE = 50

export default function ConversationsPage() {
  const params = useParams() as { lead_id?: string }
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const fromParam = searchParams.get("from")
  const toParam = searchParams.get("to")
  const statusParam = searchParams.get("status")
  const leadIdParam = searchParams.get("leadId")

  const [conversations, setConversations] = React.useState<ConversationData[]>([])
  const [initialLoading, setInitialLoading] = React.useState(true)
  const [loadMoreLoading, setLoadMoreLoading] = React.useState(false)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const [detailConv, setDetailConv] = React.useState<ConversationData | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [statusFilter, setStatusFilter] = React.useState<string>(() => {
    if (statusParam && PIPELINE_STATUSES.includes(statusParam as any)) return statusParam
    return "all"
  })
  const [leadTypeFilter, setLeadTypeFilter] = React.useState<LeadTypeFilter>("all")
  const [page, setPage] = React.useState(1)
  const [hasMore, setHasMore] = React.useState(true)

  const [searchInput, setSearchInput] = React.useState("")
  const [debouncedSearch, setDebouncedSearch] = React.useState("")
  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 400)
    return () => clearTimeout(t)
  }, [searchInput])

  // Sync status from URL when navigating (e.g. back button or shared link)
  React.useEffect(() => {
    if (statusParam && PIPELINE_STATUSES.includes(statusParam as any)) {
      setStatusFilter(statusParam)
    } else if (!statusParam || statusParam === "") {
      setStatusFilter("all")
    }
  }, [statusParam])

  const setStatusAndUrl = React.useCallback(
    (status: string) => {
      setStatusFilter(status)
      setPage(1)
      const params = new URLSearchParams(searchParams.toString())
      if (status && status !== "all") {
        params.set("status", status)
      } else {
        params.delete("status")
      }
      const q = params.toString()
      router.replace(pathname + (q ? `?${q}` : ""), { scroll: false })
    },
    [pathname, router, searchParams]
  )

  // Handle URL-based selection (leadId from Pipeline) with Ghost Selection support
  React.useEffect(() => {
    if (!leadIdParam || initialLoading) return
    
    // Check if we already have this lead in the loaded conversations
    const existing = conversations.find(c => c.lead?.id === leadIdParam)
    if (existing) {
      if (selectedId !== existing.id) {
        setSelectedId(existing.id)
      }
      return
    }

    // If not found, fetch lead info proactively to create a "Ghost" selection
    getLeadDetails(leadIdParam).then((res) => {
      // Re-verify it's not already in list (race condition check)
      if (res?.lead && !conversations.some(c => c.lead?.id === leadIdParam)) {
        const ghostId = `ghost-${res.lead.id}`
        const ghost: ConversationData = {
          id: ghostId,
          conversation_type: "ghost",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          lead: {
            id: res.lead.id,
            contact_name: res.lead.contact_name,
            company_name: res.lead.company_name,
            email: res.lead.email,
            phone: res.lead.phone,
            status: res.lead.status,
          }
        }
        setConversations(prev => [ghost, ...prev])
        setSelectedId(ghostId)
      }
    }).catch(console.error)
  }, [leadIdParam, conversations.length, initialLoading])

  // Fetch full conversation (e.g. audio_file_url) when selection changes
  React.useEffect(() => {
    if (!selectedId || selectedId.startsWith("ghost-")) {
      if (!selectedId) setDetailConv(null)
      return
    }
    setDetailLoading(true)
    getConversationById(selectedId)
      .then((data) => {
        setDetailConv(data ?? null)
      })
      .finally(() => setDetailLoading(false))
  }, [selectedId])

  // Single effect: load from DB when filters or debounced search change (server-side search + filters)
  React.useEffect(() => {
    let cancelled = false
    setInitialLoading(true)
    setPage(1)
    setConversations([])
    const status = statusFilter && statusFilter !== "all" ? statusFilter : undefined
    const search = debouncedSearch || undefined
    getConversations(CONV_PAGE_SIZE, 0, fromParam || undefined, toParam || undefined, status, undefined, search, leadTypeFilter)
      .then((data) => {
        if (cancelled) return
        const valid = Array.isArray(data) ? data : []
        setConversations(valid)
        setHasMore(valid.length >= CONV_PAGE_SIZE)
      })
      .catch((err) => {
        if (!cancelled) console.error("Error fetching conversations:", err)
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false)
      })
    return () => { cancelled = true }
  }, [fromParam, toParam, statusFilter, debouncedSearch, leadTypeFilter])

  const loadMore = React.useCallback(() => {
    const nextPage = page + 1
    const offset = page * CONV_PAGE_SIZE
    const status = statusFilter && statusFilter !== "all" ? statusFilter : undefined
    const search = debouncedSearch || undefined
    setLoadMoreLoading(true)
    getConversations(CONV_PAGE_SIZE, offset, fromParam || undefined, toParam || undefined, status, undefined, search, leadTypeFilter)
      .then((data) => {
        const valid = Array.isArray(data) ? data : []
        setConversations((prev) => [...prev, ...valid])
        setHasMore(valid.length >= CONV_PAGE_SIZE)
        setPage(nextPage)
      })
      .finally(() => setLoadMoreLoading(false))
  }, [page, statusFilter, fromParam, toParam, debouncedSearch, leadTypeFilter])

  const selectedConv = conversations.find(c => c.id === selectedId)
  const conv = detailConv ?? selectedConv ?? null

  if (initialLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 bg-background">
        <div className="text-center">
          <MessageSquare className="mx-auto h-12 w-12 animate-pulse text-muted-foreground/20" />
          <h3 className="mt-4 text-lg font-medium">Loading conversations...</h3>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-[calc(100vh-theme(spacing.12))] md:h-[calc(100vh-theme(spacing.14))] bg-white w-full">
      <DashboardHeader />
      {/* Main content split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar List */}
        <div className="flex w-full md:w-[360px] lg:w-[420px] min-w-[260px] md:min-w-[360px] flex-col border-r border-slate-100 bg-white shrink-0">
          <div className="p-4 border-b border-slate-100/60 space-y-3">
            <div className="relative w-full min-w-[220px]">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search by company, contact, or summary..."
                className="pl-9 h-11 rounded-2xl bg-white border border-slate-300 shadow-sm focus-visible:ring-1 focus-visible:ring-slate-400 focus-visible:ring-offset-0 text-[13px]"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="flex gap-2 w-full min-w-0">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 min-w-0 h-10 rounded-xl border-slate-200 text-slate-700 font-medium flex items-center justify-between gap-2 px-3"
                  >
                    <span className="min-w-0 truncate text-left">
                      {statusFilter === "all" ? "All Statuses" : getStatusLabel(statusFilter)}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-[200px]">
                  <DropdownMenuRadioGroup value={statusFilter} onValueChange={setStatusAndUrl}>
                    <DropdownMenuRadioItem value="all">All Statuses</DropdownMenuRadioItem>
                    {PIPELINE_STATUSES.map((status) => (
                      <DropdownMenuRadioItem key={status} value={status}>
                        {getStatusLabel(status)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 min-w-0 h-10 rounded-xl border-slate-200 text-slate-700 font-medium flex items-center justify-between gap-2 px-3"
                  >
                    <span className="min-w-0 truncate text-left">
                      {LEAD_TYPE_OPTIONS.find(o => o.value === leadTypeFilter)?.label ?? "All Campaigns"}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-[160px]">
                  <DropdownMenuRadioGroup value={leadTypeFilter} onValueChange={(v) => { setLeadTypeFilter(v as LeadTypeFilter); setPage(1) }}>
                    {LEAD_TYPE_OPTIONS.map(opt => (
                      <DropdownMenuRadioItem key={opt.value} value={opt.value}>{opt.label}</DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          
          <div className="flex-1 overflow-y-auto">
            {conversations.map((conv, index) => {
              const primaryName = conv.lead?.company_name || conv.lead?.contact_name || "Unknown"
              const secondaryName = conv.lead?.contact_name || ""
              const initials = (primaryName || "U L")
                .split(' ')
                .map(n => n[0])
                .join('')
                .substring(0, 2)
                .toUpperCase()

              return (
                <button
                  key={conv.id}
                  onClick={() => setSelectedId(conv.id)}
                  className={cn(
                    "flex w-full items-start gap-3.5 p-4 text-left transition-colors border-b border-slate-50 hover:bg-slate-50/80 group",
                    selectedId === conv.id && "bg-slate-50"
                  )}
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white text-[13px] font-semibold relative">
                    {initials}
                    {conv.conversation_type?.toLowerCase() === "email" ? (
                      <div className="absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-slate-700 border border-slate-100 shadow-sm">
                        <Mail className="h-[9px] w-[9px]" />
                      </div>
                    ) : conv.conversation_type?.toLowerCase() === "sms" ? (
                      <div className="absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-slate-700 border border-slate-100 shadow-sm">
                        <MessageSquare className="h-[9px] w-[9px]" />
                      </div>
                    ) : (
                      <div className="absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-slate-700 border border-slate-100 shadow-sm">
                        <Phone className="h-[9px] w-[9px]" />
                      </div>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col min-w-0 pt-0.5">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-[14px] text-slate-900 truncate">
                        {primaryName}
                      </span>
                      <span className="text-[11px] text-slate-400 whitespace-nowrap ml-2 font-medium">
                        {conv.updated_at ? new Date(conv.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {secondaryName && (
                        <span className="text-[12px] text-slate-500 truncate max-w-[120px]">
                          {secondaryName}
                        </span>
                      )}
                      {conv.conversation_type && (
                        <span className="text-[10px] uppercase font-semibold tracking-wide text-slate-400">
                          {conv.conversation_type}
                        </span>
                      )}
                      {getCampaignTypeBadge(conv.lead?.lead_type)}
                    </div>
                    <p className="text-[13px] text-slate-500 truncate leading-snug mt-1">
                      {conv.call_summary || conv.first_message_sent || (conv.all_messages_content ? conv.all_messages_content.slice(0, 120) : null) || conv.email_content?.replace(/<[^>]+>/g, "").slice(0, 120) || "No content"}
                    </p>
                    {/* Simple deterministic unread badge for first few items */}
                    {index < 4 && (
                      <div className="mt-2 flex">
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#10b981] text-[10px] font-bold text-white shadow-sm">
                          {(index % 3) + 1}
                        </span>
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
            {conversations.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 text-center px-4">
                <MessageSquare className="h-8 w-8 text-slate-200 mb-3" />
                <p className="text-sm text-slate-500 font-medium">No conversations found</p>
              </div>
            )}
            {hasMore && conversations.length > 0 && (
              <div className="p-4 border-t border-slate-100">
                <Button
                  variant="outline"
                  className="w-full h-11 rounded-xl border-slate-200"
                  disabled={loadMoreLoading}
                  onClick={loadMore}
                >
                  {loadMoreLoading ? "Loading…" : "Load more"}
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* Right Panel / Detail View */}
        <div className="flex flex-1 flex-col h-full bg-white overflow-hidden relative">
          {conv ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-100 px-8 py-5 shrink-0 bg-white z-10">
                <div className="flex items-center gap-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-700 text-lg font-bold shrink-0">
                    {(conv.lead?.company_name || conv.lead?.contact_name || "U L").split(/\s+/).map((n) => n[0]).join("").substring(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    {conv.lead?.contact_name && conv.lead.contact_name.trim() && !/^unknown(\s+lead)?$/i.test(conv.lead.contact_name.trim()) ? (
                      <>
                        <h2 className="text-lg font-bold text-slate-900 leading-tight truncate">{conv.lead.contact_name}</h2>
                        <p className="text-[13px] font-medium text-slate-500 mt-0.5 truncate">{conv.lead?.company_name || "N/A"}</p>
                      </>
                    ) : (
                      <>
                        <h2 className="text-lg font-bold text-slate-900 leading-tight truncate">{conv.lead?.company_name || "Unknown Lead"}</h2>
                        <p className="text-[13px] font-medium text-slate-500 mt-0.5">Unknown Lead</p>
                      </>
                    )}
                  </div>
                  {conv.lead?.status != null && conv.lead.status !== "" && (
                    <Badge className={cn("shrink-0 font-semibold text-[11px] uppercase tracking-wide", getStatusColorClass(conv.lead.status))}>
                      {getDisplayStatusLabel(conv.lead.status)}
                    </Badge>
                  )}
                  {conv.lead?.lead_type && (
                    <Badge className={cn("shrink-0 font-bold text-[10px] border", conv.lead.lead_type === "mql" || conv.lead.lead_type === "mqlHubspotList" ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-orange-50 text-orange-700 border-orange-200")}>
                      {conv.lead.lead_type === "mql" ? "MQL" : conv.lead.lead_type === "mqlHubspotList" ? "MQL List" : "Cold"}
                      {conv.lead.mql_new_or_existing ? ` · ${conv.lead.mql_new_or_existing}` : ""}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-lg border-slate-200 text-slate-700 hover:bg-slate-50"
                    onClick={() => {
                      if (conv.lead?.id) {
                        window.open(`/sales-pipeline?leadId=${conv.lead.id}`, "_blank")
                      }
                    }}
                  >
                    <ExternalLink className="h-4 w-4 mr-2" />
                    Go to Lead
                  </Button>
                  <Button variant="outline" size="sm" className="h-9 rounded-lg border-slate-200 text-red-600 hover:text-red-700 hover:bg-red-50" onClick={async () => {
                    if (confirm("Delete this conversation?") && selectedConv) {
                      const res = await deleteConversation(selectedConv.id)
                      if (res.success) {
                        setConversations(prev => prev.filter(c => c.id !== selectedConv.id))
                        setSelectedId(null)
                        setDetailConv(null)
                      }
                    }
                  }}>
                    <Trash2 className="h-4 w-4 mr-2" />
                    Delete
                  </Button>
                </div>
              </div>
              
              <div className="flex-1 flex flex-col overflow-hidden bg-slate-50/30">
                {detailLoading ? (
                  <div className="flex flex-1 items-center justify-center p-8">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-slate-700" />
                  </div>
                ) : (
                  <Tabs key={conv.id} defaultValue={conv.conversation_type?.toLowerCase() === "email" ? "email" : conv.conversation_type?.toLowerCase() === "sms" ? "sms" : "calls"} className="flex-1 flex flex-col overflow-hidden">
                    <div className="px-8 pt-4 pb-2 bg-white border-b border-slate-100 shrink-0">
                      <TabsList className="h-11 bg-slate-100/80 p-1 rounded-xl gap-1">
                        <TabsTrigger value="email" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm">Email</TabsTrigger>
                        <TabsTrigger value="sms" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm">SMS</TabsTrigger>
                        <TabsTrigger value="calls" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm">Calls</TabsTrigger>
                      </TabsList>
                    </div>
                    <div className="flex-1 overflow-auto p-8">
                      <div className="max-w-3xl mx-auto space-y-6">
                        <TabsContent value="email" className="mt-0 space-y-6">
                          <div className="space-y-3">
                            <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2 px-1">
                              <Mail className="h-4 w-4 text-slate-400" />
                              Email
                            </h3>
                            <EmailSmsBubbles
                              blocks={parseSentReceivedBlocks(conv.email_content ?? "")}
                              emptyLabel="No email content for this conversation."
                              variant="email"
                            />
                          </div>
                        </TabsContent>
                        <TabsContent value="sms" className="mt-0 space-y-6">
                          <div className="space-y-3">
                            <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2 px-1">
                              <MessageSquare className="h-4 w-4 text-slate-400" />
                              SMS
                            </h3>
                            <EmailSmsBubbles
                              blocks={(() => {
                                const fromAll = parseSentReceivedBlocks(conv.all_messages_content ?? "")
                                if (fromAll.length > 0) return fromAll
                                const fallback: { direction: "sent" | "received"; body: string }[] = []
                                if (conv.first_message_sent) fallback.push({ direction: "sent", body: conv.first_message_sent.trim() })
                                if (conv.second_message_sent) fallback.push({ direction: "sent", body: conv.second_message_sent.trim() })
                                if (conv.third_message_sent) fallback.push({ direction: "sent", body: conv.third_message_sent.trim() })
                                return fallback
                              })()}
                              emptyLabel="No SMS messages for this conversation."
                              variant="sms"
                            />
                          </div>
                        </TabsContent>
                        <TabsContent value="calls" className="mt-0 space-y-6">
                          <div className="space-y-3">
                            <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2 px-1">
                              <MessageSquare className="h-4 w-4 text-slate-400" />
                              Transcript
                            </h3>
                            <div className="bg-slate-50/80 rounded-2xl p-4 border border-slate-200 shadow-sm min-h-[100px]">
                              <CallTranscriptChat transcript={conv.call_transcript} />
                            </div>
                          </div>
                          <div className="space-y-3">
                            <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2 px-1">
                              <Phone className="h-4 w-4 text-slate-400" />
                              Call recording
                            </h3>
                            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden" role="region" aria-label="Call recording">
                              {conv.audio_file_url ? (
                                <div className="p-4">
                                  <audio
                                    controls
                                    preload="metadata"
                                    className="w-full h-12 rounded-xl [&::-webkit-media-controls-panel]:bg-slate-100"
                                    src={conv.audio_file_url}
                                    style={{ minHeight: 48 }}
                                  >
                                    Your browser does not support the audio element.
                                  </audio>
                                </div>
                              ) : (
                                <div className="p-6 flex items-center justify-center gap-3 text-slate-500">
                                  <Phone className="h-5 w-5 shrink-0" />
                                  <span className="text-sm font-medium">No recording available</span>
                                </div>
                              )}
                            </div>
                          </div>
                          {conv.call_summary && (
                            <div className="space-y-3 pb-8">
                              <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2 px-1">
                                <Clock className="h-4 w-4 text-slate-400" />
                                AI Summary
                              </h3>
                              <div className="bg-indigo-50/50 rounded-xl p-6 border border-indigo-100 text-[14px] leading-relaxed italic text-indigo-900 shadow-sm">
                                {conv.call_summary}
                              </div>
                            </div>
                          )}
                        </TabsContent>
                      </div>
                    </div>
                  </Tabs>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center text-center p-8 bg-slate-50/30">
              <div className="h-20 w-20 rounded-full border-2 border-slate-100 bg-white shadow-sm flex items-center justify-center mb-5">
                <MessageSquare className="h-8 w-8 text-slate-300" strokeWidth={1.5} />
              </div>
              <h3 className="text-xl font-bold text-slate-900">Select a conversation</h3>
              <p className="text-slate-500 font-medium max-w-xs mt-2 text-[14px]">
                Choose a conversation from the list to start messaging
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
