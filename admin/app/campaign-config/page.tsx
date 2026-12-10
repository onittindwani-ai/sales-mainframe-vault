"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchCampaignConfig, updateCampaignConfig, CampaignConfigRow } from "@/lib/api";
import { BUSINESS_NAME } from "@/lib/branding";

function LeadTypeBadge({ leadType }: { leadType: string }) {
  const isNew = leadType === "new";
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${
        isNew
          ? "bg-green-50 text-green-700 border border-green-200"
          : "bg-blue-50 text-blue-700 border border-blue-200"
      }`}
    >
      {isNew ? "New Leads" : "Existing Leads"}
    </span>
  );
}

function CampaignRow({ row, onSaved }: { row: CampaignConfigRow; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const [campaignId, setCampaignId] = useState(row.instantly_campaign_id ?? "");
  const [campaignName, setCampaignName] = useState(row.campaign_name ?? "");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setCampaignId(row.instantly_campaign_id ?? "");
    setCampaignName(row.campaign_name ?? "");
  }, [row.instantly_campaign_id, row.campaign_name]);

  const mutation = useMutation({
    mutationFn: () =>
      updateCampaignConfig(row.lead_type, {
        instantly_campaign_id: campaignId.trim(),
        campaign_name: campaignName.trim() || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["campaign-config"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      onSaved();
    },
  });

  const isDirty =
    campaignId.trim() !== (row.instantly_campaign_id ?? "") ||
    campaignName.trim() !== (row.campaign_name ?? "");

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6 space-y-4">
      <div className="flex items-center justify-between">
        <LeadTypeBadge leadType={row.lead_type} />
        <span className="text-xs text-gray-400">
          {row.lead_type === "new"
            ? "Applies to email_1 → email_3 (new cadence)"
            : "Applies to email_1 → email_4 (existing cadence)"}
        </span>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Campaign Name</label>
        <input
          type="text"
          value={campaignName}
          onChange={(e) => setCampaignName(e.target.value)}
          placeholder={`e.g. ${BUSINESS_NAME} — New Leads Outreach`}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Instantly Campaign ID</label>
        <input
          type="text"
          value={campaignId}
          onChange={(e) => setCampaignId(e.target.value)}
          placeholder="Paste Instantly campaign UUID…"
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {mutation.isError && (
        <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">
          Save failed. Please try again.
        </p>
      )}

      <button
        type="button"
        onClick={() => mutation.mutate()}
        disabled={mutation.isPending || !campaignId.trim() || !isDirty}
        className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
      >
        {mutation.isPending
          ? "Saving…"
          : saved
          ? "Saved ✓"
          : "Save Campaign ID"}
      </button>
    </div>
  );
}

export default function CampaignConfigPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ["campaign-config"],
    queryFn: fetchCampaignConfig,
    staleTime: 300_000,
  });

  return (
    <div className="p-6 max-w-2xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Campaign Config</h1>
        <p className="text-sm text-gray-500 mt-0.5">
          Set the Instantly campaign ID for each lead type. Saving updates all email steps for that type.
        </p>
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load campaign config.
        </div>
      )}

      {isLoading && (
        <div className="space-y-4">
          {[0, 1].map((i) => (
            <div key={i} className="bg-white rounded-xl border border-gray-100 shadow-sm p-6 h-48 animate-pulse" />
          ))}
        </div>
      )}

      {!isLoading && data && (
        <div className="space-y-4">
          {data.map((row) => (
            <CampaignRow
              key={row.lead_type}
              row={row}
              onSaved={() => queryClient.invalidateQueries({ queryKey: ["campaign-config"] })}
            />
          ))}
        </div>
      )}

      <div className="mt-6 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">
        <strong>Note:</strong> Saving a campaign ID here updates ALL email steps for that lead type in the database.
        New leads use one Instantly campaign for all 3 emails; existing leads use one campaign for all 4 emails.
      </div>
    </div>
  );
}
