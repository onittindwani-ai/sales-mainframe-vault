"use client";

import { useState, useEffect, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchConversations,
  fetchLeadConversation,
  fetchLeadCalls,
  type ConversationRow,
  type ConversationDetail,
  type LeadCall,
} from "@/lib/api";

// ── Channel config ────────────────────────────────────────────────────────────

const CHANNELS = [
  { key: "", label: "All", icon: "🗂" },
  { key: "sms", label: "SMS", icon: "📱" },
  { key: "email", label: "Email", icon: "📧" },
  { key: "calls", label: "Calls", icon: "📞" },
] as const;

type ChannelKey = "" | "sms" | "email" | "calls";

// ── Lead type filter ──────────────────────────────────────────────────────────

const LEAD_TYPES = [
  { key: "",    label: "All Leads"  },
  { key: "mql", label: "MQL Leads" },
  { key: "cold", label: "Cold Leads" },
] as const;

type LeadTypeKey = "" | "mql" | "cold";

// ── Status filter groups (normalized from raw leads.status values) ─────────────
// Each `pattern` is sent to the backend as a ILIKE '%pattern%' match on leads.status

const STATUS_GROUPS = [
  { label: "All Statuses",       pattern: "" },
  { label: "Appointment Booked", pattern: "Appointment Booked" },
  { label: "Appointment No Show",pattern: "No Show" },
  { label: "Callback Requested", pattern: "Requested Callback" },
  { label: "Email Sequence",     pattern: "Email Sequence" },
  { label: "SMS Sequence",       pattern: "SMS Sent" },
  { label: "Interested",         pattern: "Interested" },
  { label: "Voicemail",          pattern: "Voicemail" },
  { label: "Replied",            pattern: "Repl" },
  { label: "Rejected",           pattern: "Rejected" },
  { label: "Incorrect Contact",  pattern: "Incorrect Contact" },
  { label: "Active / Booked",    pattern: "active" },
] as const;

// ── Message parsing ───────────────────────────────────────────────────────────

interface ParsedMessage {
  direction: "sent" | "received";
  text: string;
}

/**
 * Splits conversation text into individual message bubbles.
 * Handles both \n and \n\n separators between "Sent:" / "Received:" labels.
 * Each occurrence of a label starts a NEW bubble — labels themselves are not shown.
 */
function parseMessages(content: string | null): ParsedMessage[] {
  if (!content?.trim()) return [];

  // Find every occurrence of "Sent:" or "Received:" (case-insensitive).
  // Everything between one label and the next is that message's body.
  const labelRegex = /(?:^|\n)(sent|received):\s*/gi;
  const positions: { direction: "sent" | "received"; textStart: number; labelStart: number }[] = [];
  let match: RegExpExecArray | null;

  while ((match = labelRegex.exec(content)) !== null) {
    const direction = match[1].toLowerCase() === "sent" ? "sent" : "received";
    positions.push({
      direction,
      labelStart: match.index,
      textStart: match.index + match[0].length,
    });
  }

  const result: ParsedMessage[] = [];
  for (let i = 0; i < positions.length; i++) {
    const { direction, textStart } = positions[i];
    const end = i + 1 < positions.length ? positions[i + 1].labelStart : content.length;
    const text = content.slice(textStart, end).trim();
    if (text) result.push({ direction, text });
  }
  return result;
}

// ── Utility ───────────────────────────────────────────────────────────────────

function timeAgo(isoStr: string | null): string {
  if (!isoStr) return "—";
  const diff = Date.now() - new Date(isoStr).getTime();
  const m = Math.floor(diff / 60000);
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (h < 24) return `${h}h ago`;
  if (d < 30) return `${d}d ago`;
  return new Date(isoStr).toLocaleDateString();
}

function formatDuration(secs: number | null): string {
  if (!secs) return "—";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function ChannelBadge({ active, label }: { active: boolean; label: string }) {
  if (!active) return null;
  const style: Record<string, string> = {
    SMS:   "bg-purple-100 text-purple-700",
    Email: "bg-orange-100 text-orange-700",
    Calls: "bg-blue-100 text-blue-700",
  };
  return (
    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${style[label] ?? "bg-gray-100 text-gray-600"}`}>
      {label}
    </span>
  );
}

function MessageBubble({ msg }: { msg: ParsedMessage }) {
  const isSent = msg.direction === "sent";
  return (
    <div className={`flex ${isSent ? "justify-end" : "justify-start"} mb-2`}>
      <div
        className={`max-w-[78%] px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words shadow-sm ${
          isSent
            ? "bg-blue-600 text-white rounded-br-sm"
            : "bg-white border border-gray-200 text-gray-800 rounded-bl-sm"
        }`}
      >
        {msg.text}
      </div>
    </div>
  );
}

function ChatView({ content, emptyLabel }: { content: string | null; emptyLabel: string }) {
  const messages = parseMessages(content);
  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">
        {emptyLabel}
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4 space-y-0.5">
      {messages.map((msg, i) => (
        <MessageBubble key={i} msg={msg} />
      ))}
    </div>
  );
}

function CallCard({
  call,
  index,
  isSelected,
  onSelect,
}: {
  call: LeadCall;
  index: number;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const statusColor: Record<string, string> = {
    completed:  "text-green-600 bg-green-50",
    ended:      "text-green-600 bg-green-50",
    failed:     "text-red-600 bg-red-50",
    no_answer:  "text-gray-500 bg-gray-100",
  };

  return (
    <div
      onClick={onSelect}
      className={`cursor-pointer rounded-xl border p-4 mb-3 transition-all ${
        isSelected ? "border-blue-400 bg-blue-50 shadow-sm" : "border-gray-200 bg-white hover:border-gray-300"
      }`}
    >
      <div className="flex items-start justify-between">
        <div>
          <span className="text-sm font-semibold text-gray-800">Call #{index + 1}</span>
          {call.call_made_at && (
            <span className="ml-2 text-xs text-gray-400">{call.call_made_at}</span>
          )}
        </div>
        {call.call_status && (
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColor[call.call_status] ?? "text-gray-600 bg-gray-100"}`}>
            {call.call_status}
          </span>
        )}
      </div>
      {call.total_duration_seconds !== null && (
        <p className="text-xs text-gray-500 mt-1">Duration: {formatDuration(call.total_duration_seconds)}</p>
      )}
      {call.lead_phone_number && (
        <p className="text-xs text-gray-400 font-mono mt-0.5">{call.lead_phone_number}</p>
      )}

      {isSelected && (
        <div className="mt-3 space-y-3 border-t border-blue-200 pt-3">
          {call.call_recording_url && (
            <div>
              <p className="text-xs font-semibold text-gray-600 mb-1">Recording</p>
              <audio controls className="w-full h-9 rounded" src={call.call_recording_url} />
            </div>
          )}
          {call.call_summary && (
            <div>
              <p className="text-xs font-semibold text-gray-600 mb-1">Summary</p>
              <p className="text-xs text-gray-700 leading-relaxed bg-gray-50 rounded-lg p-2">
                {call.call_summary}
              </p>
            </div>
          )}
          {call.call_transcript && (
            <div>
              <p className="text-xs font-semibold text-gray-600 mb-1">Transcript</p>
              <div className="text-xs text-gray-700 leading-relaxed bg-gray-50 rounded-lg p-2 max-h-52 overflow-y-auto whitespace-pre-wrap">
                {call.call_transcript}
              </div>
            </div>
          )}
          {!call.call_recording_url && !call.call_summary && !call.call_transcript && (
            <p className="text-xs text-gray-400">No recording or transcript available.</p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Detail panel ──────────────────────────────────────────────────────────────

const DETAIL_TABS = [
  { key: "sms",   label: "SMS",   icon: "📱" },
  { key: "email", label: "Email", icon: "📧" },
  { key: "calls", label: "Calls", icon: "📞" },
] as const;

type DetailTab = "sms" | "email" | "calls";

function DetailPanel({ row }: { row: ConversationRow }) {
  const [tab, setTab] = useState<DetailTab>(
    row.has_sms ? "sms" : row.has_email ? "email" : "calls"
  );
  const [selectedCallIndex, setSelectedCallIndex] = useState<number | null>(null);

  const convQ = useQuery({
    queryKey: ["conversation-detail", row.lead_id],
    queryFn: () => fetchLeadConversation(row.lead_id),
    staleTime: 60_000,
  });

  const callsQ = useQuery({
    queryKey: ["lead-calls", row.lead_id],
    queryFn: () => fetchLeadCalls(row.lead_id),
    enabled: tab === "calls",
    staleTime: 60_000,
  });

  const convRows: ConversationDetail[] = convQ.data ?? [];
  const mergedSms   = convRows.map((r) => r.all_messages_content).filter(Boolean).join("\n") || null;
  const mergedEmail = convRows.map((r) => r.email_content).filter(Boolean).join("\n") || null;
  const calls: LeadCall[] = callsQ.data ?? [];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-5 py-4 border-b border-gray-100 bg-white">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-base font-bold text-gray-900">{row.lead_name}</h2>
            <p className="text-xs text-gray-500">{row.company_name}</p>
          </div>
          <div className="text-right">
            {row.lead_email && <p className="text-xs text-gray-500 font-mono">{row.lead_email}</p>}
            {row.lead_phone && <p className="text-xs text-gray-400 font-mono">{row.lead_phone}</p>}
          </div>
        </div>

        {/* Channel tabs */}
        <div className="flex gap-1 mt-3">
          {DETAIL_TABS.map((t) => {
            const hasData = t.key === "sms" ? row.has_sms : t.key === "email" ? row.has_email : row.has_calls;
            return (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                disabled={!hasData && tab !== t.key}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  tab === t.key
                    ? "bg-blue-600 text-white shadow-sm"
                    : hasData
                    ? "text-gray-700 bg-gray-100 hover:bg-gray-200"
                    : "text-gray-400 bg-gray-50 cursor-default"
                }`}
              >
                <span>{t.icon}</span> {t.label}
                {!hasData && <span className="opacity-40">—</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Content */}
      {convQ.isLoading ? (
        <div className="flex-1 flex items-center justify-center text-gray-400 text-sm animate-pulse">
          Loading…
        </div>
      ) : tab === "sms" ? (
        <div className="flex-1 flex flex-col overflow-hidden bg-gray-50">
          <ChatView content={mergedSms} emptyLabel="No SMS messages yet" />
        </div>
      ) : tab === "email" ? (
        <div className="flex-1 flex flex-col overflow-hidden bg-gray-50">
          <ChatView content={mergedEmail} emptyLabel="No email messages yet" />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 bg-gray-50">
          {callsQ.isLoading ? (
            <p className="text-sm text-gray-400 text-center mt-8">Loading calls…</p>
          ) : calls.length === 0 ? (
            <p className="text-sm text-gray-400 text-center mt-8">No calls found for this lead.</p>
          ) : (
            calls.map((call, i) => (
              <CallCard
                key={call.call_id ?? i}
                call={call}
                index={i}
                isSelected={selectedCallIndex === i}
                onSelect={() => setSelectedCallIndex(selectedCallIndex === i ? null : i)}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ── Conversation list item ────────────────────────────────────────────────────

function ConvListItem({
  row,
  isSelected,
  onSelect,
}: {
  row: ConversationRow;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const preview = row.sms_preview ?? row.email_preview ?? "";
  const cleanPreview = preview.replace(/^(Sent|Received): /, "").slice(0, 90);

  return (
    <button
      onClick={onSelect}
      className={`w-full text-left px-4 py-3.5 border-b border-gray-100 transition-colors hover:bg-gray-50 ${
        isSelected ? "bg-blue-50 border-l-2 border-l-blue-500" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-0.5">
            <span className="text-sm font-semibold text-gray-900 truncate">{row.lead_name}</span>
          </div>
          {row.company_name && (
            <p className="text-xs text-gray-400 truncate">{row.company_name}</p>
          )}
          {cleanPreview && (
            <p className="text-xs text-gray-500 mt-1 truncate leading-relaxed">{cleanPreview}</p>
          )}
          <div className="flex gap-1 mt-1.5">
            <ChannelBadge active={row.has_sms}   label="SMS" />
            <ChannelBadge active={row.has_email}  label="Email" />
            <ChannelBadge active={row.has_calls}  label="Calls" />
          </div>
        </div>
        <div className="text-right shrink-0">
          <span className="text-[10px] text-gray-400">{timeAgo(row.last_updated)}</span>
        </div>
      </div>
    </button>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function ConversationsPage() {
  const [leadType, setLeadType]             = useState<LeadTypeKey>("");
  const [channel, setChannel]               = useState<ChannelKey>("");
  const [statusPattern, setStatusPattern]   = useState("");
  const [search, setSearch]                 = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage]                     = useState(1);
  const [selectedLead, setSelectedLead]     = useState<ConversationRow | null>(null);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 350);
    return () => clearTimeout(t);
  }, [search]);

  // Reset page on filter change
  useEffect(() => { setPage(1); }, [leadType, channel, statusPattern, debouncedSearch]);

  const { data, isLoading } = useQuery({
    queryKey: ["conversations", leadType, channel, statusPattern, debouncedSearch, page],
    queryFn: () =>
      fetchConversations({
        page,
        limit: 30,
        search:     debouncedSearch || undefined,
        channel:    channel || undefined,
        status:     statusPattern || undefined,
        lead_type: leadType || undefined,
      }),
    staleTime: 60_000,
  });

  const rows: ConversationRow[] = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / 30);

  const handleSelect = useCallback((row: ConversationRow) => {
    setSelectedLead((prev) => (prev?.lead_id === row.lead_id ? null : row));
  }, []);

  return (
    <div className="flex h-[calc(100vh-0px)] overflow-hidden">
      {/* ── Left panel ── */}
      <div
        className={`flex flex-col border-r border-gray-200 bg-white transition-all ${
          selectedLead ? "w-[38%] min-w-[280px]" : "flex-1"
        }`}
      >
        {/* Header */}
        <div className="px-4 pt-5 pb-3 border-b border-gray-100">
          <h1 className="text-xl font-bold text-gray-900 mb-3">Conversations</h1>

          {/* Lead type filter */}
          <div className="flex gap-1 mb-3 bg-gray-100 rounded-xl p-1 w-fit">
            {LEAD_TYPES.map((lt) => (
              <button
                key={lt.key}
                onClick={() => setLeadType(lt.key as LeadTypeKey)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  leadType === lt.key
                    ? "bg-white text-gray-900 shadow-sm"
                    : "text-gray-600 hover:text-gray-800"
                }`}
              >
                {lt.label}
              </button>
            ))}
          </div>

          {/* Channel tabs */}
          <div className="flex gap-1 mb-3 flex-wrap">
            {CHANNELS.map((ch) => (
              <button
                key={ch.key}
                onClick={() => setChannel(ch.key as ChannelKey)}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  channel === ch.key
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-gray-600 bg-gray-100 hover:bg-gray-200"
                }`}
              >
                <span>{ch.icon}</span> {ch.label}
              </button>
            ))}
          </div>

          {/* Status filter dropdown */}
          <select
            value={statusPattern}
            onChange={(e) => setStatusPattern(e.target.value)}
            className="w-full mb-2 px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-700"
          >
            {STATUS_GROUPS.map((s) => (
              <option key={s.pattern} value={s.pattern}>
                {s.label}
              </option>
            ))}
          </select>

          {/* Search */}
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, email, phone, company…"
            className="w-full px-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
          />
          <p className="text-xs text-gray-400 mt-1.5">
            {total} conversation{total !== 1 ? "s" : ""}
          </p>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="space-y-0">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="px-4 py-4 border-b border-gray-100 animate-pulse">
                  <div className="h-4 bg-gray-200 rounded w-3/4 mb-2" />
                  <div className="h-3 bg-gray-100 rounded w-1/2" />
                </div>
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-gray-400">
              <span className="text-3xl mb-2">💬</span>
              <p className="text-sm">No conversations found</p>
            </div>
          ) : (
            rows.map((row) => (
              <ConvListItem
                key={row.lead_id}
                row={row}
                isSelected={selectedLead?.lead_id === row.lead_id}
                onSelect={() => handleSelect(row)}
              />
            ))
          )}
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-2 border-t border-gray-100 bg-gray-50">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page === 1}
              className="text-xs text-gray-500 hover:text-gray-800 disabled:opacity-40 px-2 py-1 rounded hover:bg-gray-100 transition"
            >
              ← Prev
            </button>
            <span className="text-xs text-gray-400">{page} / {totalPages}</span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page === totalPages}
              className="text-xs text-gray-500 hover:text-gray-800 disabled:opacity-40 px-2 py-1 rounded hover:bg-gray-100 transition"
            >
              Next →
            </button>
          </div>
        )}
      </div>

      {/* ── Right panel ── */}
      {selectedLead && (
        <div className="flex-1 flex flex-col overflow-hidden bg-gray-50 min-w-0 relative">
          <button
            onClick={() => setSelectedLead(null)}
            className="absolute top-4 right-4 z-10 w-7 h-7 flex items-center justify-center rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 text-sm transition"
            title="Close"
          >
            ✕
          </button>
          <DetailPanel row={selectedLead} />
        </div>
      )}

      {/* Empty right state */}
      {!selectedLead && rows.length > 0 && (
        <div className="hidden lg:flex flex-1 items-center justify-center text-gray-300 flex-col gap-2">
          <span className="text-5xl">💬</span>
          <p className="text-sm">Select a conversation</p>
        </div>
      )}
    </div>
  );
}
