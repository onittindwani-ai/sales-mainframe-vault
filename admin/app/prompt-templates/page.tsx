"use client";

import { useState, useEffect } from "react";
import { fetchPromptTemplates, updatePromptTemplate, type AiPromptTemplate } from "@/lib/api";

interface TemplateState {
  value: string;
  saving: boolean;
  saved: boolean;
  error: string | null;
}

type TemplatesMap = Record<string, TemplateState>;

export default function PromptTemplatesPage() {
  const [templates, setTemplates] = useState<AiPromptTemplate[]>([]);
  const [states, setStates] = useState<TemplatesMap>({});
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    fetchPromptTemplates()
      .then((data) => {
        setTemplates(data);
        const initial: TemplatesMap = {};
        for (const t of data) {
          initial[t.type] = { value: t.prompt_template, saving: false, saved: false, error: null };
        }
        setStates(initial);
      })
      .catch((err: unknown) => {
        setFetchError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }, []);

  function handleChange(type: string, value: string) {
    setStates((prev) => ({
      ...prev,
      [type]: { ...prev[type]!, value, saved: false, error: null },
    }));
  }

  async function handleSave(type: string) {
    const state = states[type];
    if (!state) return;

    setStates((prev) => ({
      ...prev,
      [type]: { ...prev[type]!, saving: true, error: null, saved: false },
    }));

    try {
      await updatePromptTemplate(type, state.value);
      setStates((prev) => ({
        ...prev,
        [type]: { ...prev[type]!, saving: false, saved: true },
      }));
      setTimeout(() => {
        setStates((prev) => ({
          ...prev,
          [type]: { ...prev[type]!, saved: false },
        }));
      }, 3000);
    } catch (err: unknown) {
      setStates((prev) => ({
        ...prev,
        [type]: {
          ...prev[type]!,
          saving: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }

  const LABELS: Record<string, string> = {
    email_sequence: "Email Sequence Prompt",
    sms_sequence: "SMS Sequence Prompt",
  };

  const DESCRIPTIONS: Record<string, string> = {
    email_sequence: "Used to generate personalized email_1, email_2, and email_3 content for each lead.",
    sms_sequence: "Used to generate personalized sms_1, sms_2, and sms_3 content for each lead.",
  };

  if (loading) {
    return (
      <div className="p-8 text-gray-500 text-sm">Loading prompt templates…</div>
    );
  }

  if (fetchError) {
    return (
      <div className="p-8 text-red-600 text-sm">
        Failed to load templates: {fetchError}
      </div>
    );
  }

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">AI Prompt Templates</h1>
        <p className="mt-1 text-sm text-gray-500">
          Edit the AI prompts used to generate personalized email and SMS sequences for each lead.
          Use <code className="bg-gray-100 px-1 rounded text-xs">{"{{variable_name}}"}</code> placeholders.
        </p>
      </div>

      <div className="space-y-8">
        {templates.map((template) => {
          const state = states[template.type];
          if (!state) return null;

          return (
            <div key={template.type} className="bg-white border border-gray-200 rounded-lg p-6 shadow-sm">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h2 className="text-base font-semibold text-gray-900">
                    {LABELS[template.type] ?? template.type}
                  </h2>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {DESCRIPTIONS[template.type] ?? template.description}
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    Last updated: {new Date(template.updated_at).toLocaleString()}
                  </p>
                </div>
                <span className="text-xs font-mono bg-gray-100 text-gray-600 px-2 py-1 rounded">
                  {template.type}
                </span>
              </div>

              <textarea
                className="w-full h-72 font-mono text-xs border border-gray-300 rounded-md p-3 resize-y focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                value={state.value}
                onChange={(e) => handleChange(template.type, e.target.value)}
                spellCheck={false}
              />

              <div className="flex items-center gap-3 mt-3">
                <button
                  onClick={() => void handleSave(template.type)}
                  disabled={state.saving}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors"
                >
                  {state.saving ? "Saving…" : "Save"}
                </button>

                {state.saved && (
                  <span className="text-sm text-green-600 font-medium">Saved successfully</span>
                )}

                {state.error && (
                  <span className="text-sm text-red-600">Error: {state.error}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
