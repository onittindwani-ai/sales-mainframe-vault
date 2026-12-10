"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchSmsSequences, updateSmsSequence, type SmsSequence } from "@/lib/api";

const VARIABLE_HINTS = ["{{first_name}}", "{{company_name}}", "{{location}}", "{{rep_name}}"];

function SmsCard({ seq }: { seq: SmsSequence }) {
  const queryClient = useQueryClient();
  const [template, setTemplate] = useState(seq.message_template);
  const [isActive, setIsActive] = useState(seq.is_active);
  const [notes, setNotes] = useState(seq.notes ?? "");
  const [saved, setSaved] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      updateSmsSequence(seq.sequence_key, {
        message_template: template,
        is_active: isActive,
        notes,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sequences-sms"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-semibold text-gray-900 font-mono">{seq.sequence_key}</h3>
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <span className="text-sm text-gray-600">Active</span>
          <button
            type="button"
            onClick={() => setIsActive(!isActive)}
            className={`relative w-10 h-5 rounded-full transition-colors ${
              isActive ? "bg-green-500" : "bg-gray-300"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${
                isActive ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </label>
      </div>

      <div className="mb-2">
        <label className="text-xs text-gray-500 mb-1 block">Message Template</label>
        <textarea
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          rows={4}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
        />
        <div className="flex flex-wrap gap-1 mt-1">
          {VARIABLE_HINTS.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setTemplate((t) => t + v)}
              className="text-xs px-2 py-0.5 bg-blue-50 text-blue-700 rounded hover:bg-blue-100 font-mono"
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3">
        <label className="text-xs text-gray-500 mb-1 block">Notes</label>
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional notes…"
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {mutation.isError && (
        <p className="text-sm text-red-600 mb-2">Save failed. Please try again.</p>
      )}

      <button
        type="button"
        onClick={() => mutation.mutate()}
        disabled={mutation.isPending}
        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors"
      >
        {mutation.isPending ? "Saving…" : saved ? "Saved ✓" : "Save"}
      </button>
    </div>
  );
}

export default function SmsSequencesPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["sequences-sms"],
    queryFn: fetchSmsSequences,
    staleTime: 300_000,
  });

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">SMS Sequences</h1>
        <p className="text-sm text-gray-500 mt-0.5">Edit SMS message templates for each step</p>
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load SMS sequences.
        </div>
      )}

      {isLoading ? (
        <div className="grid md:grid-cols-2 gap-4">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
              <div className="h-4 w-20 bg-gray-200 rounded animate-pulse mb-3" />
              <div className="h-24 bg-gray-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {(data ?? []).map((seq) => (
            <SmsCard key={seq.sequence_key} seq={seq} />
          ))}
        </div>
      )}
    </div>
  );
}
