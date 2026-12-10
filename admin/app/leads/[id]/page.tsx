"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { fetchLead, type LeadLog } from "@/lib/api";
import { StatusBadge } from "@/components/status-badge";
import { formatDate } from "@/lib/utils";

function LeadField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-gray-500 font-medium uppercase tracking-wide">{label}</dt>
      <dd className="mt-0.5 text-sm text-gray-900">{value || "—"}</dd>
    </div>
  );
}

function TimelineItem({ log }: { log: LeadLog }) {
  return (
    <div className="flex gap-4 relative">
      <div className="flex flex-col items-center">
        <div className="w-2.5 h-2.5 rounded-full bg-gray-400 mt-1 shrink-0 z-10" />
        <div className="w-px flex-1 bg-gray-200 mt-1" />
      </div>
      <div className="pb-4 flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2 mb-1">
          <StatusBadge value={log.action_type} type="action" />
          <StatusBadge value={log.status} />
          <span className="text-xs text-gray-400 font-mono">{log.sequence_key}</span>
          <span className="text-xs text-gray-400 ml-auto">{formatDate(log.created_at)}</span>
        </div>
        {log.error_message && (
          <p className="text-xs text-red-600 bg-red-50 rounded px-2 py-1 mt-1">
            {log.error_message}
          </p>
        )}
      </div>
    </div>
  );
}

export default function LeadDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const { data, isLoading, error } = useQuery({
    queryKey: ["lead", id],
    queryFn: () => fetchLead(id),
    staleTime: 60_000,
    enabled: !!id,
  });

  if (isLoading) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="h-6 w-32 bg-gray-200 rounded animate-pulse mb-6" />
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 bg-white rounded-xl p-6 shadow-sm">
          {Array.from({ length: 9 }).map((_, i) => (
            <div key={i}>
              <div className="h-3 w-20 bg-gray-200 rounded animate-pulse mb-1" />
              <div className="h-4 w-32 bg-gray-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <button onClick={() => router.back()} className="text-blue-600 text-sm hover:underline mb-4 flex items-center gap-1">
          ← Back
        </button>
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load lead details.
        </div>
      </div>
    );
  }

  const { lead, logs } = data;
  const fullName = `${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim();

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <button
        onClick={() => router.back()}
        className="text-blue-600 text-sm hover:underline mb-5 flex items-center gap-1"
      >
        ← Back to Leads
      </button>

      <div className="flex items-start justify-between mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{fullName || "Unknown Lead"}</h1>
          <p className="text-sm text-gray-500">{lead.company_name ?? ""}</p>
        </div>
        <StatusBadge value={lead.status} className="text-sm px-3 py-1" />
      </div>

      {/* Lead fields */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 mb-6">
        <h2 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wide">Lead Details</h2>
        <dl className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-4">
          <LeadField label="Email" value={lead.email} />
          <LeadField label="Phone" value={lead.phone} />
          <LeadField label="Company" value={lead.company_name} />
          <LeadField label="Location" value={lead.location as string} />
          <LeadField label="Rep Name" value={lead.rep_name as string} />
          <LeadField label="Current Step" value={String(lead.current_step ?? "—")} />
          <LeadField label="Status" value={<StatusBadge value={lead.status} />} />
          <LeadField label="Next Outreach" value={formatDate(lead.next_outreach_at)} />
          <LeadField label="Created" value={formatDate(lead.created_at)} />
        </dl>
      </div>

      {/* Outreach timeline */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
        <h2 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wide">
          Outreach Timeline ({logs.length} events)
        </h2>
        {logs.length === 0 ? (
          <p className="text-sm text-gray-400">No outreach activity yet.</p>
        ) : (
          <div className="mt-2">
            {logs.map((log) => (
              <TimelineItem key={log.id} log={log} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
