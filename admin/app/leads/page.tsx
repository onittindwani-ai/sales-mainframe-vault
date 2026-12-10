"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { fetchLeads, type Lead } from "@/lib/api";
import { DataTable, Pagination } from "@/components/data-table";
import { StatusBadge } from "@/components/status-badge";
import { formatDate } from "@/lib/utils";

const STATUS_OPTIONS = ["", "active", "completed", "paused", "error"];

const LEAD_TYPES = [
  { key: "",             label: "All Leads"      },
  { key: "mql",         label: "MQL Leads"      },
  { key: "mql_new",     label: "New MQL Leads"  },
  { key: "mql_existing",label: "Old MQL Leads"  },
  { key: "cold",        label: "Cold Leads"     },
] as const;

type LeadTypeKey = "" | "mql" | "mql_new" | "mql_existing" | "cold";

function MqlTypeBadge({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  if (value === "new") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-green-50 text-green-700 border border-green-200 whitespace-nowrap">
        New MQL
      </span>
    );
  }
  if (value === "existing") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
        Old MQL
      </span>
    );
  }
  return null;
}

export default function LeadsPage() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [leadType, setLeadType] = useState<LeadTypeKey>("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");

  const effectiveLeadType = leadType || undefined;

  const { data, isLoading, error } = useQuery({
    queryKey: ["leads", page, leadType, status, search],
    queryFn: () => fetchLeads({ page, limit: 50, status, search, lead_type: effectiveLeadType }),
    staleTime: 60_000,
  });

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setSearch(searchInput);
    setPage(1);
  }

  function handleStatusChange(e: React.ChangeEvent<HTMLSelectElement>) {
    setStatus(e.target.value);
    setPage(1);
  }

  const columns = [
    {
      key: "name",
      header: "Name",
      render: (row: Lead) =>
        `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || "—",
    },
    { key: "company_name", header: "Company" },
    { key: "phone", header: "Phone" },
    { key: "email", header: "Email" },
    {
      key: "current_step",
      header: "Step",
      render: (row: Lead) => (
        <span className="font-mono text-xs bg-gray-100 px-1.5 py-0.5 rounded">
          {row.current_step ?? "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row: Lead) => <StatusBadge value={row.status} />,
    },
    {
      key: "next_outreach_at",
      header: "Next Outreach",
      render: (row: Lead) => formatDate(row.next_outreach_at),
    },
    {
      key: "mql_lead_new_or_existing",
      header: "MQL Type",
      render: (row: Lead) => <MqlTypeBadge value={row.mql_lead_new_or_existing as string | null} />,
    },
    {
      key: "created_at",
      header: "Created",
      render: (row: Lead) => formatDate(row.created_at),
    },
  ];

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Leads</h1>
        <p className="text-sm text-gray-500 mt-0.5">All outreach leads</p>
      </div>

      {/* Lead type filter */}
      <div className="flex gap-1 mb-4 bg-gray-100 rounded-xl p-1 w-fit">
        {LEAD_TYPES.map((lt) => (
          <button
            key={lt.key}
            onClick={() => { setLeadType(lt.key as LeadTypeKey); setPage(1); }}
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

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <form onSubmit={handleSearch} className="flex gap-2">
          <input
            type="text"
            placeholder="Search name, email, company…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 w-64"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700 transition-colors"
          >
            Search
          </button>
          {search && (
            <button
              type="button"
              onClick={() => { setSearch(""); setSearchInput(""); setPage(1); }}
              className="px-3 py-2 border border-gray-300 rounded-lg text-sm hover:bg-gray-50"
            >
              Clear
            </button>
          )}
        </form>

        <select
          value={status}
          onChange={handleStatusChange}
          className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s === "" ? "All Statuses" : s.charAt(0).toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load leads.
        </div>
      )}

      <DataTable
        columns={columns as Parameters<typeof DataTable>[0]["columns"]}
        data={(data?.data ?? []) as Record<string, unknown>[]}
        isLoading={isLoading}
        onRowClick={(row) => router.push(`/leads/${(row as Lead).id}`)}
        emptyMessage="No leads found."
      />

      <Pagination
        page={page}
        total={data?.total ?? 0}
        limit={50}
        onPageChange={setPage}
      />
    </div>
  );
}
