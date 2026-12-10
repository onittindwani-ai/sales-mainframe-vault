"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchLogs, fetchCallLogs, fetchServerLogs,
  type OutreachLog, type CallLogRow, type ServerLogLine,
} from "@/lib/api";
import { DataTable, Pagination } from "@/components/data-table";
import { StatusBadge } from "@/components/status-badge";
import { formatDate } from "@/lib/utils";

type Tab = "outreach" | "calls" | "server";
const LIMIT_OPTIONS = [20, 50, 100];

// ── helpers ────────────────────────────────────────────────────────────────────

function levelColor(level: string): string {
  if (level === "error") return "text-red-600 bg-red-50";
  if (level === "warn")  return "text-yellow-700 bg-yellow-50";
  if (level === "debug") return "text-gray-400 bg-gray-50";
  return "text-green-700 bg-green-50";
}

function fmtDuration(sec: number | null): string {
  if (!sec) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function truncate(s: string | null | undefined, n = 80): string {
  if (!s) return "—";
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// ── Outreach tab ───────────────────────────────────────────────────────────────

const ACTION_OPTIONS = ["", "call", "sms", "email"];
const STATUS_OPTIONS = ["", "sent", "failed", "skipped", "no_answer"];

function OutreachTab() {
  const [page, setPage]             = useState(1);
  const [limit, setLimit]           = useState(25);
  const [actionType, setActionType] = useState("");
  const [status, setStatus]         = useState("");
  const [dateFrom, setDateFrom]     = useState("");
  const [dateTo, setDateTo]         = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["logs", page, limit, actionType, status, dateFrom, dateTo],
    queryFn: () => fetchLogs({ page, limit, action_type: actionType || undefined, status: status || undefined, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined }),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  const columns = [
    { key: "lead_name",    header: "Lead",   render: (r: OutreachLog) => r.lead_name ?? "—" },
    { key: "lead_email",   header: "Email",  render: (r: OutreachLog) => r.lead_email ?? "—" },
    { key: "action_type",  header: "Type",   render: (r: OutreachLog) => <StatusBadge value={r.action_type} type="action" /> },
    { key: "sequence_step",header: "Step",   render: (r: OutreachLog) => <span className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">{r.sequence_step}</span> },
    { key: "status",       header: "Status", render: (r: OutreachLog) => <StatusBadge value={r.status} /> },
    { key: "triggered_at", header: "Time",   render: (r: OutreachLog) => formatDate(r.triggered_at) },
    { key: "error_message",header: "Error",  render: (r: OutreachLog) => r.error_message ? <span className="text-xs text-red-600 truncate max-w-xs block" title={r.error_message}>{r.error_message}</span> : "—" },
  ];

  return (
    <>
      <div className="flex flex-wrap gap-3 mb-4">
        <select value={actionType} onChange={e => { setActionType(e.target.value); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
          {ACTION_OPTIONS.map(a => <option key={a} value={a}>{a === "" ? "All Types" : a.charAt(0).toUpperCase() + a.slice(1)}</option>)}
        </select>
        <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
          {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s === "" ? "All Statuses" : s.replace(/_/g, " ").replace(/^\w/, c => c.toUpperCase())}</option>)}
        </select>
        <input type="date" value={dateFrom} onChange={e => { setDateFrom(e.target.value); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm" />
        <span className="self-center text-sm text-gray-500">→</span>
        <input type="date" value={dateTo} onChange={e => { setDateTo(e.target.value); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm" />
        {(actionType || status || dateFrom || dateTo) && (
          <button onClick={() => { setActionType(""); setStatus(""); setDateFrom(""); setDateTo(""); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm hover:bg-gray-50">Clear</button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-gray-500">Per page</span>
          <select value={limit} onChange={e => { setLimit(parseInt(e.target.value, 10)); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
            {LIMIT_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>
      {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">Failed to load outreach logs.</div>}
      <DataTable columns={columns as Parameters<typeof DataTable>[0]["columns"]} data={(data?.data ?? []) as Record<string, unknown>[]} isLoading={isLoading} emptyMessage="No outreach logs yet — logs appear once the scheduler starts processing leads." />
      <Pagination page={page} total={data?.total ?? 0} limit={limit} onPageChange={setPage} />
    </>
  );
}

// ── Calls tab ──────────────────────────────────────────────────────────────────

function CallsTab() {
  const [page, setPage]   = useState(1);
  const [limit, setLimit] = useState(25);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["call-logs", page, limit, search],
    queryFn: () => fetchCallLogs({ page, limit, search: search || undefined }),
    staleTime: 30_000,
  });

  const columns = [
    { key: "lead_id",     header: "Lead ID",  render: (r: CallLogRow) => <span className="font-mono text-xs">{(r.lead_id ?? "—").slice(0, 8)}…</span> },
    { key: "call_status", header: "Status",   render: (r: CallLogRow) => <StatusBadge value={r.call_status ?? "unknown"} /> },
    { key: "call_type",   header: "Type",     render: (r: CallLogRow) => r.call_type_normal_or_followup ?? "—" },
    { key: "duration",    header: "Duration", render: (r: CallLogRow) => fmtDuration(r.total_duration_seconds) },
    { key: "phone",       header: "Phone",    render: (r: CallLogRow) => r.lead_phone_number ?? "—" },
    { key: "summary",     header: "Summary",  render: (r: CallLogRow) => <span title={r.call_summary ?? ""}>{truncate(r.call_summary, 60)}</span> },
    { key: "created_at",  header: "Time",     render: (r: CallLogRow) => formatDate(r.created_at) },
    {
      key: "expand",
      header: "",
      render: (r: CallLogRow) => (
        <button
          onClick={() => setExpanded(expanded === r.id ? null : r.id)}
          className="text-xs text-blue-600 hover:underline whitespace-nowrap"
        >
          {expanded === r.id ? "Hide" : "Transcript"}
        </button>
      ),
    },
  ];

  return (
    <>
      <div className="flex gap-3 mb-4">
        <input
          type="text"
          placeholder="Search by lead ID, phone, or summary…"
          value={search}
          onChange={e => { setSearch(e.target.value); setPage(1); }}
          className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-500">Per page</span>
          <select value={limit} onChange={e => { setLimit(parseInt(e.target.value, 10)); setPage(1); }} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
            {LIMIT_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>
      {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">Failed to load call logs.</div>}
      <div className="space-y-0">
        <DataTable
          columns={columns as unknown as Parameters<typeof DataTable>[0]["columns"]}
          data={(data?.data ?? []) as unknown as Record<string, unknown>[]}
          isLoading={isLoading}
          emptyMessage="No call records found."
        />
        {/* Transcript expansion rows */}
        {(data?.data ?? []).filter(r => r.id === expanded).map(r => (
          <div key={r.id} className="border border-blue-200 rounded-lg bg-blue-50 p-4 mt-2 text-xs font-mono whitespace-pre-wrap text-gray-700 max-h-64 overflow-y-auto">
            {r.call_transcript ?? "(no transcript)"}
          </div>
        ))}
      </div>
      <Pagination page={page} total={data?.total ?? 0} limit={limit} onPageChange={setPage} />
    </>
  );
}

// ── Server Logs tab ────────────────────────────────────────────────────────────

const SERVER_LOG_TYPES = [
  { value: "all",   label: "All"    },
  { value: "out",   label: "stdout" },
  { value: "error", label: "stderr" },
];

function ServerLogsTab() {
  const [lines, setLines]   = useState(200);
  const [type, setType]     = useState<"all" | "out" | "error">("all");
  const [search, setSearch] = useState("");

  const [refreshTick, setRefreshTick] = useState(0);
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["server-logs", lines, type, search, refreshTick],
    queryFn: () => fetchServerLogs({ lines, type, search: search || undefined }),
    staleTime: 0,           // always treat as stale so manual refresh always fires
    refetchInterval: 15_000,
  });

  const logs = data?.data ?? [];

  return (
    <>
      <div className="flex flex-wrap gap-3 mb-4">
        <select value={type} onChange={e => setType(e.target.value as "all" | "out" | "error")} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
          {SERVER_LOG_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <input
          type="text"
          placeholder="Filter by keyword…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="flex-1 max-w-xs px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <select value={lines} onChange={e => setLines(parseInt(e.target.value, 10))} className="px-3 py-2 border border-gray-300 rounded-lg text-sm">
          {[100, 200, 500, 1000].map(n => <option key={n} value={n}>Last {n} lines</option>)}
        </select>
        <button
          onClick={() => setRefreshTick(t => t + 1)}
          disabled={isFetching}
          className={`px-3 py-2 border border-gray-300 rounded-lg text-sm hover:bg-gray-50 transition-opacity ${isFetching ? "opacity-50 cursor-wait" : ""}`}
        >
          {isFetching ? "↻ Loading…" : "↻ Refresh"}
        </button>
        <span className="self-center text-xs text-gray-400">Auto-refreshes every 15 s</span>
      </div>

      {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">Failed to load server logs.</div>}

      {isLoading ? (
        <div className="text-sm text-gray-500 py-8 text-center">Loading server logs…</div>
      ) : logs.length === 0 ? (
        <div className="text-sm text-gray-500 py-8 text-center">No log lines found.</div>
      ) : (
        <div className="border border-gray-200 rounded-lg overflow-hidden bg-gray-950 max-h-[600px] overflow-y-auto">
          <table className="w-full text-xs font-mono">
            <thead className="sticky top-0 bg-gray-900 text-gray-400">
              <tr>
                <th className="px-3 py-2 text-left w-36">Time</th>
                <th className="px-3 py-2 text-left w-16">Level</th>
                <th className="px-3 py-2 text-left">Message</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((line, i) => (
                <tr key={i} className="border-t border-gray-800 hover:bg-gray-900">
                  <td className="px-3 py-1 text-gray-500 whitespace-nowrap">{line.timestamp || "—"}</td>
                  <td className="px-3 py-1">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${levelColor(line.level)}`}>
                      {line.level}
                    </span>
                  </td>
                  <td className="px-3 py-1 text-gray-200 break-all">{line.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-gray-400 mt-2">{logs.length} lines shown</p>
    </>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

const TABS: { id: Tab; label: string; desc: string }[] = [
  { id: "outreach", label: "Outreach Activity", desc: "Calls, SMS, emails dispatched by the scheduler" },
  { id: "calls",    label: "Call Records",       desc: "All call transcripts & summaries ({CALL_COUNT}+ entries)" },
  { id: "server",   label: "Server Logs",        desc: "Live PM2 stdout/stderr — every event, error, webhook hit" },
];

export default function LogsPage() {
  const [tab, setTab] = useState<Tab>("server");

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Unified Logs</h1>
        <p className="text-sm text-gray-500 mt-0.5">All activity across the MQL system — outreach, calls, and live server events</p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-gray-200 mb-6">
        {TABS.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors ${
              tab === t.id
                ? "border-blue-600 text-blue-600 bg-blue-50"
                : "border-transparent text-gray-600 hover:text-gray-900 hover:bg-gray-50"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab description */}
      <p className="text-xs text-gray-500 mb-4">
        {TABS.find(t => t.id === tab)?.desc}
      </p>

      {tab === "outreach" && <OutreachTab />}
      {tab === "calls"    && <CallsTab />}
      {tab === "server"   && <ServerLogsTab />}
    </div>
  );
}
