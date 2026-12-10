"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchEmailSequences, updateEmailSequence } from "@/lib/api";
import { BUSINESS_NAME } from "@/lib/branding";

const EMAIL_STEPS = ["email_1","email_2","email_3","email_4","email_5","email_6","email_7"];

export default function EmailSequencesPage() {
  const queryClient = useQueryClient();
  const [campaignId, setCampaignId] = useState("");
  const [campaignName, setCampaignName] = useState("");
  const [saved, setSaved] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ["sequences-email"],
    queryFn: fetchEmailSequences,
    staleTime: 300_000,
  });

  useEffect(() => {
    const first = data?.[0];
    if (first) {
      if (!campaignId && first.instantly_campaign_id) setCampaignId(first.instantly_campaign_id);
      if (!campaignName && first.campaign_name) setCampaignName(first.campaign_name);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const mutation = useMutation({
    mutationFn: async () => {
      for (const key of EMAIL_STEPS) {
        await updateEmailSequence(key, {
          instantly_campaign_id: campaignId,
          campaign_name: campaignName,
        });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sequences-email"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  return (
    <div className="p-6 max-w-2xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Email Sequences</h1>
        <p className="text-sm text-gray-500 mt-0.5">All 7 email steps share one Instantly campaign</p>
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load email sequences.
        </div>
      )}

      <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6 space-y-5">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Campaign Name</label>
          <input
            type="text"
            value={campaignName}
            onChange={(e) => setCampaignName(e.target.value)}
            placeholder={`e.g. ${BUSINESS_NAME} MQL Outreach`}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Instantly Campaign ID</label>
          <input
            type="text"
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            placeholder="Paste Instantly campaign ID…"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <p className="text-xs text-gray-400 mt-1">Applied to all 7 email steps (email_1 → email_7)</p>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          {EMAIL_STEPS.map((s) => (
            <span key={s} className="text-xs px-2 py-0.5 bg-orange-50 text-orange-700 rounded font-mono border border-orange-100">{s}</span>
          ))}
        </div>

        {mutation.isError && (
          <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">Save failed. Please try again.</p>
        )}

        <button
          type="button"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending || isLoading || !campaignId.trim()}
          className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors"
        >
          {mutation.isPending ? "Saving all 7 steps…" : saved ? "Saved ✓" : "Save Campaign ID to All Steps"}
        </button>
      </div>

      {!isLoading && data && (
        <div className="mt-4 bg-gray-50 rounded-lg border border-gray-100 overflow-hidden">
          <div className="px-4 py-2 border-b border-gray-200 text-xs font-semibold text-gray-500 uppercase tracking-wider">Current DB State</div>
          {data.map((row) => (
            <div key={row.sequence_key} className="flex items-center justify-between px-4 py-2 border-b border-gray-100 last:border-0">
              <span className="font-mono text-sm text-gray-700">{row.sequence_key}</span>
              <span className="text-sm text-gray-400 font-mono truncate max-w-xs">{row.instantly_campaign_id || "—"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
