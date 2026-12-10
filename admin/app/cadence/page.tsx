"use client";

import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchCadence, updateCadence, type CadenceWeek, type CadenceStep } from "@/lib/api";

const ACTION_OPTIONS = ["call", "sms", "email", "wait"];

const ACTION_META: Record<string, { icon: string; bg: string; border: string; text: string; badge: string }> = {
  call:  { icon: "📞", bg: "bg-blue-50",   border: "border-blue-200",  text: "text-blue-900",  badge: "bg-blue-600 text-white" },
  sms:   { icon: "💬", bg: "bg-purple-50", border: "border-purple-200",text: "text-purple-900",badge: "bg-purple-600 text-white" },
  email: { icon: "✉️",  bg: "bg-orange-50", border: "border-orange-200",text: "text-orange-900",badge: "bg-orange-500 text-white" },
  wait:  { icon: "⏳", bg: "bg-gray-50",   border: "border-gray-200",  text: "text-gray-700",  badge: "bg-gray-500 text-white" },
};

const SMS_KEYS   = ["text_1","text_2","text_3","text_4","text_5","text_6","text_7"];
const EMAIL_KEYS = ["email_1","email_2","email_3","email_4","email_5","email_6","email_7"];
const CALL_KEYS  = ["call_1","call_2","call_3","call_4","call_5","call_6","call_7"];

function seqKeysFor(action: string) {
  if (action === "call")  return CALL_KEYS;
  if (action === "sms")   return SMS_KEYS;
  if (action === "email") return EMAIL_KEYS;
  return [];
}

type EditableStep = CadenceStep & { disabled?: boolean };
type EditableDay  = { day: number; steps: EditableStep[] };
type EditableWeek = { week: number; days: EditableDay[] };

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-200 focus:outline-none ${
        on ? "bg-green-500 border-green-500" : "bg-gray-300 border-gray-300"
      }`}
      title={on ? "Enabled — click to disable" : "Disabled — click to enable"}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-md transform transition-transform duration-200 ${
          on ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function StepCard({
  step, si, totalSteps,
  onUpdate, onMove, onRemove,
}: {
  step: EditableStep; si: number; totalSteps: number;
  onUpdate: (patch: Partial<EditableStep>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  const meta = ACTION_META[step.action] ?? ACTION_META.wait;
  const keys = seqKeysFor(step.action);
  const isDisabled = !!step.disabled;

  return (
    <div className={`rounded-xl border-2 p-4 transition-all ${meta.bg} ${meta.border} ${isDisabled ? "opacity-50 grayscale" : ""}`}>
      {/* Header row */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${meta.badge}`}>
            {meta.icon} {step.action.toUpperCase()}
          </span>
          {step.sequence_key && (
            <span className="text-xs font-mono text-gray-500 bg-white/70 px-1.5 py-0.5 rounded border border-gray-200">
              {step.sequence_key}
            </span>
          )}
        </div>
        {/* Controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => onMove(-1)}
            disabled={si === 0}
            className="w-6 h-6 flex items-center justify-center rounded-md bg-white border border-gray-200 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed text-xs transition-colors"
            title="Move up"
          >▲</button>
          <button
            onClick={() => onMove(1)}
            disabled={si === totalSteps - 1}
            className="w-6 h-6 flex items-center justify-center rounded-md bg-white border border-gray-200 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed text-xs transition-colors"
            title="Move down"
          >▼</button>
          <button
            onClick={onRemove}
            className="w-6 h-6 flex items-center justify-center rounded-md bg-white border border-red-200 text-red-400 hover:bg-red-50 hover:text-red-600 text-xs transition-colors"
            title="Remove step"
          >✕</button>
        </div>
      </div>

      {/* Action selector */}
      <div className="mb-2">
        <label className="text-xs font-medium text-gray-500 block mb-1">Action type</label>
        <select
          value={step.action}
          onChange={(e) => {
            const a = e.target.value;
            onUpdate({ action: a, sequence_key: seqKeysFor(a)[0] ?? undefined });
          }}
          className="w-full text-sm bg-white border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-400"
        >
          {ACTION_OPTIONS.map((a) => (
            <option key={a} value={a}>{ACTION_META[a]?.icon} {a}</option>
          ))}
        </select>
      </div>

      {/* Sequence key selector */}
      {keys.length > 0 && (
        <div className="mb-3">
          <label className="text-xs font-medium text-gray-500 block mb-1">Sequence key</label>
          <select
            value={step.sequence_key ?? ""}
            onChange={(e) => onUpdate({ sequence_key: e.target.value })}
            className="w-full text-sm bg-white border border-gray-200 rounded-lg px-3 py-1.5 font-mono focus:outline-none focus:ring-2 focus:ring-blue-400"
          >
            {keys.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
      )}

      {/* Enable/Disable toggle */}
      <div className="flex items-center justify-between pt-2 border-t border-white/60">
        <span className={`text-xs font-medium ${isDisabled ? "text-gray-400" : "text-green-600"}`}>
          {isDisabled ? "Disabled" : "Enabled"}
        </span>
        <Toggle on={!isDisabled} onChange={(v) => onUpdate({ disabled: !v })} />
      </div>
    </div>
  );
}

export default function CadencePage() {
  const queryClient = useQueryClient();
  const [activeWeek, setActiveWeek] = useState(0);
  const [weeks, setWeeks] = useState<EditableWeek[]>([]);
  const [cadenceName, setCadenceName] = useState("mql_standard");
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ["cadence"],
    queryFn: fetchCadence,
    staleTime: 300_000,
  });

  useEffect(() => {
    if (data) {
      setCadenceName(data.cadence_name);
      setWeeks(data.schedule.weeks as EditableWeek[]);
      setDirty(false);
    }
  }, [data]);

  const mutation = useMutation({
    mutationFn: () => updateCadence({ cadence_name: cadenceName, schedule: { weeks } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cadence"] });
      setSaved(true);
      setDirty(false);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  function mark() { setDirty(true); setSaved(false); }

  function updateStep(wi: number, di: number, si: number, patch: Partial<EditableStep>) {
    setWeeks((prev) => prev.map((w, wi2) => wi2 !== wi ? w : {
      ...w, days: w.days.map((d, di2) => di2 !== di ? d : {
        ...d, steps: d.steps.map((s, si2) => si2 !== si ? s : { ...s, ...patch })
      })
    }));
    mark();
  }

  function moveStep(wi: number, di: number, si: number, dir: -1 | 1) {
    setWeeks((prev) => prev.map((w, wi2) => wi2 !== wi ? w : {
      ...w, days: w.days.map((d, di2) => {
        if (di2 !== di) return d;
        const steps = [...d.steps];
        const ni = si + dir;
        if (ni < 0 || ni >= steps.length) return d;
        [steps[si], steps[ni]] = [steps[ni], steps[si]];
        return { ...d, steps };
      })
    }));
    mark();
  }

  function removeStep(wi: number, di: number, si: number) {
    setWeeks((prev) => prev.map((w, wi2) => wi2 !== wi ? w : {
      ...w, days: w.days.map((d, di2) => di2 !== di ? d : {
        ...d, steps: d.steps.filter((_, i) => i !== si)
      })
    }));
    mark();
  }

  function addStep(wi: number, di: number) {
    setWeeks((prev) => prev.map((w, wi2) => wi2 !== wi ? w : {
      ...w, days: w.days.map((d, di2) => di2 !== di ? d : {
        ...d, steps: [...d.steps, { action: "call", sequence_key: "call_1" }]
      })
    }));
    mark();
  }

  const currentWeek = weeks[activeWeek];

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {/* Page header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Cadence</h1>
          <p className="text-sm text-gray-400 mt-0.5 font-mono">{cadenceName}</p>
        </div>
        <div className="flex items-center gap-3">
          {dirty && (
            <span className="text-xs text-amber-600 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-full font-medium">
              ● Unsaved changes
            </span>
          )}
          <button
            type="button"
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending || !dirty}
            className={`px-5 py-2.5 rounded-lg text-sm font-semibold transition-all shadow-sm ${
              dirty
                ? "bg-blue-600 hover:bg-blue-700 text-white shadow-blue-200"
                : "bg-gray-100 text-gray-400 cursor-not-allowed"
            }`}
          >
            {mutation.isPending ? "Saving…" : saved ? "✓ Saved" : "Save Changes"}
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-2 mb-6">
        {ACTION_OPTIONS.map((a) => {
          const m = ACTION_META[a];
          return (
            <span key={a} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold border ${m.bg} ${m.border} ${m.text}`}>
              {m.icon} {a.charAt(0).toUpperCase() + a.slice(1)}
            </span>
          );
        })}
      </div>

      {error && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load cadence data.
        </div>
      )}
      {mutation.isError && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Save failed. Please try again.
        </div>
      )}

      {isLoading && (
        <div className="bg-white rounded-xl border border-gray-100 p-6 animate-pulse">
          <div className="flex gap-2 mb-4">{[1,2,3,4].map(i => <div key={i} className="h-9 w-20 bg-gray-200 rounded-lg" />)}</div>
          <div className="flex gap-4">{[1,2,3].map(i => <div key={i} className="h-48 w-56 bg-gray-100 rounded-xl" />)}</div>
        </div>
      )}

      {!isLoading && weeks.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          {/* Week tabs */}
          <div className="flex border-b border-gray-100 bg-gray-50/80 px-2 pt-2 gap-1">
            {weeks.map((w, idx) => (
              <button
                key={w.week}
                onClick={() => setActiveWeek(idx)}
                className={`px-5 py-2.5 text-sm font-semibold rounded-t-lg transition-all ${
                  activeWeek === idx
                    ? "bg-white text-blue-600 border border-gray-100 border-b-white shadow-sm -mb-px"
                    : "text-gray-500 hover:text-gray-700 hover:bg-white/60"
                }`}
              >
                Week {w.week}
              </button>
            ))}
          </div>

          {currentWeek && (
            <div className="p-5 overflow-x-auto">
              <div className="flex gap-4 min-w-max">
                {currentWeek.days.map((day, di) => (
                  <div key={day.day} className="w-64 flex flex-col">
                    {/* Day header */}
                    <div className="flex items-center justify-between mb-3 px-1">
                      <span className="text-sm font-bold text-gray-800">Day {day.day}</span>
                      <span className="text-xs text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">
                        {day.steps.length} step{day.steps.length !== 1 ? "s" : ""}
                      </span>
                    </div>

                    {/* Steps */}
                    <div className="flex flex-col gap-3 flex-1">
                      {day.steps.map((step, si) => (
                        <StepCard
                          key={si}
                          step={step as EditableStep}
                          si={si}
                          totalSteps={day.steps.length}
                          onUpdate={(patch) => updateStep(activeWeek, di, si, patch)}
                          onMove={(dir) => moveStep(activeWeek, di, si, dir)}
                          onRemove={() => removeStep(activeWeek, di, si)}
                        />
                      ))}

                      {/* Add step button */}
                      <button
                        onClick={() => addStep(activeWeek, di)}
                        className="w-full py-3 text-sm text-blue-500 hover:text-blue-700 border-2 border-dashed border-blue-200 hover:border-blue-400 hover:bg-blue-50 rounded-xl transition-all font-medium"
                      >
                        + Add step
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
