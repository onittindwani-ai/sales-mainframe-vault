"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { apiClient } from "@/lib/api";
import { AGENT_NAME, BUSINESS_NAME } from "@/lib/branding";

// ── Types ─────────────────────────────────────────────────────────────────────

type CallState = "idle" | "connecting" | "active" | "ended";

interface TranscriptEntry {
  role: "agent" | "user";
  text: string;
  isFinal?: boolean;
}

interface FormData {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  company_name: string;
}

// ── Waveform animation ────────────────────────────────────────────────────────

function Waveform({ active }: { active: boolean }) {
  const bars = [3, 6, 9, 5, 8, 4, 7, 10, 5, 6, 8, 4, 9, 6, 3];
  return (
    <div className="flex items-center justify-center gap-[3px] h-12">
      {bars.map((h, i) => (
        <div
          key={i}
          className={`w-1 rounded-full transition-all ${active ? "bg-blue-500" : "bg-gray-300"}`}
          style={{
            height: active ? `${h * 3}px` : "4px",
            animation: active ? `wave ${0.8 + i * 0.07}s ease-in-out infinite alternate` : "none",
            animationDelay: `${i * 0.05}s`,
          }}
        />
      ))}
      <style>{`
        @keyframes wave {
          from { transform: scaleY(0.3); }
          to   { transform: scaleY(1); }
        }
      `}</style>
    </div>
  );
}

// ── Timer ─────────────────────────────────────────────────────────────────────

function useTimer(running: boolean) {
  const [secs, setSecs] = useState(0);
  const ref = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (running) {
      setSecs(0);
      ref.current = setInterval(() => setSecs((s) => s + 1), 1000);
    } else {
      if (ref.current) clearInterval(ref.current);
    }
    return () => { if (ref.current) clearInterval(ref.current); };
  }, [running]);

  const m = Math.floor(secs / 60).toString().padStart(2, "0");
  const s = (secs % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

// ── Status badge ──────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const s = status.toLowerCase();
  const isSpeaking = s.includes("speaking");
  const isListening = s.includes("listening") || s.includes("thinking");
  const isConnecting = s.includes("connecting") || s.includes("idle");

  const cfg = isSpeaking
    ? { dot: "bg-blue-500 animate-pulse", text: "text-blue-700", bg: "bg-blue-50 border-blue-200", label: `${AGENT_NAME} is speaking` }
    : isListening
    ? { dot: "bg-green-500 animate-pulse", text: "text-green-700", bg: "bg-green-50 border-green-200", label: "Listening…" }
    : isConnecting
    ? { dot: "bg-yellow-500 animate-pulse", text: "text-yellow-700", bg: "bg-yellow-50 border-yellow-200", label: "Connecting…" }
    : { dot: "bg-gray-400", text: "text-gray-600", bg: "bg-gray-50 border-gray-200", label: status || "Ready" };

  return (
    <div className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs font-semibold ${cfg.bg} ${cfg.text}`}>
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${cfg.dot}`} />
      {cfg.label}
    </div>
  );
}

// ── Input field ───────────────────────────────────────────────────────────────

function Field({
  label, id, type = "text", placeholder, value, onChange, required,
}: {
  label: string; id: keyof FormData; type?: string; placeholder: string;
  value: string; onChange: (v: string) => void; required?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full px-3.5 py-2.5 rounded-lg border border-gray-200 bg-white text-sm text-gray-900 placeholder-gray-400
          focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-shadow"
        autoComplete={type === "email" ? "email" : type === "tel" ? "tel" : "off"}
      />
    </div>
  );
}

// ── Transcript bubble ─────────────────────────────────────────────────────────

function Bubble({ entry }: { entry: TranscriptEntry }) {
  const isAgent = entry.role === "agent";
  return (
    <div className={`flex gap-2.5 ${isAgent ? "" : "flex-row-reverse"}`}>
      <div
        className={`w-7 h-7 rounded-full flex-shrink-0 flex items-center justify-center text-xs font-bold text-white ${
          isAgent ? "bg-blue-600" : "bg-gray-500"
        }`}
      >
        {isAgent ? "A" : "Y"}
      </div>
      <div className={`max-w-[75%] ${isAgent ? "" : "items-end flex flex-col"}`}>
        <p className={`text-[10px] font-semibold mb-1 ${isAgent ? "text-blue-600" : "text-gray-500 text-right"}`}>
          {isAgent ? AGENT_NAME : "You"}
        </p>
        <div
          className={`px-3.5 py-2.5 rounded-2xl text-sm leading-relaxed ${
            isAgent
              ? "bg-blue-50 text-gray-800 rounded-tl-sm border border-blue-100"
              : "bg-gray-900 text-white rounded-tr-sm"
          } ${entry.isFinal === false ? "opacity-60" : ""}`}
        >
          {entry.text}
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function WebRtcPage() {
  const [form, setForm] = useState<FormData>({
    first_name: "", last_name: "", email: "", phone: "", company_name: "",
  });
  const [callState, setCallState] = useState<CallState>("idle");
  const [status, setStatus] = useState("");
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [error, setError] = useState("");
  const [leadId, setLeadId] = useState<string>("");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sessionRef = useRef<any>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const timer = useTimer(callState === "active");

  // Auto-scroll transcript
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcripts]);

  const cleanup = useCallback(() => {
    sessionRef.current = null;
    setCallState("idle");
    setStatus("");
    setTranscripts([]);
    setError("");
    setLeadId("");
  }, []);

  const endCall = useCallback(async () => {
    try {
      if (sessionRef.current) await sessionRef.current.leaveCall();
    } catch { /* ignore */ }
    cleanup();
  }, [cleanup]);

  const startCall = useCallback(async () => {
    const { first_name, last_name, email, phone, company_name } = form;
    if (!first_name || !last_name || !email || !phone || !company_name) {
      setError("All fields are required.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Enter a valid email address.");
      return;
    }

    setError("");
    setCallState("connecting");
    setStatus("connecting");

    try {
      const { data } = await apiClient.post("/webrtc/start-call", form);
      if (!data.success || !data.joinUrl) throw new Error(data.error ?? "No joinUrl returned.");

      setLeadId(data.leadId ?? "");

      // Dynamic import so Next.js doesn't try to SSR the browser-only SDK
      const { UltravoxSession } = await import("ultravox-client");
      const session = new UltravoxSession();
      sessionRef.current = session;

      session.addEventListener("status", () => {
        const s: string = session.status ?? "";
        setStatus(s);
        if (s.toLowerCase().includes("disconnect") || s.toLowerCase().includes("ended")) {
          cleanup();
        }
      });

      session.addEventListener("transcripts", () => {
        const raw = session.transcripts ?? [];
        const entries: TranscriptEntry[] = raw.map((t: { speaker?: string; role?: string; text?: string; isFinal?: boolean }) => ({
          role: (t.speaker === "agent" || t.role === "agent") ? "agent" : "user",
          text: t.text ?? "",
          isFinal: t.isFinal ?? true,
        }));
        setTranscripts(entries.filter((e) => e.text));
      });

      await session.joinCall(data.joinUrl);
      setCallState("active");

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Failed to start call: ${msg}`);
      setCallState("idle");
      setStatus("");
    }
  }, [form, cleanup]);

  const updateField = (key: keyof FormData) => (v: string) => {
    setForm((f) => ({ ...f, [key]: v }));
    if (error) setError("");
  };

  const isSpeaking = status.toLowerCase().includes("speaking");

  return (
    <div className="min-h-full bg-gray-50">
      {/* Page header */}
      <div className="bg-white border-b border-gray-200 px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-gray-900">AI Caller — WebRTC Testing</h1>
            <p className="text-sm text-gray-500 mt-0.5">Test {AGENT_NAME} live in-browser without placing a phone call</p>
          </div>
          <div className="flex items-center gap-2 text-xs text-gray-400 bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5">
            <span className="w-2 h-2 rounded-full bg-green-400 inline-block" />
            Agent ID: 00c119cc
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-8">
        {callState === "idle" || callState === "connecting" ? (
          /* ── Form view ─────────────────────────────────────────────────────── */
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            {/* Left: form */}
            <div className="lg:col-span-3">
              <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-6 py-5 border-b border-gray-100 bg-gradient-to-r from-blue-600 to-blue-700">
                  <h2 className="text-base font-semibold text-white">Lead Information</h2>
                  <p className="text-xs text-blue-200 mt-0.5">This will create or match an existing lead in the database</p>
                </div>
                <div className="p-6 space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="First Name" id="first_name" placeholder="John" value={form.first_name} onChange={updateField("first_name")} required />
                    <Field label="Last Name" id="last_name" placeholder="Smith" value={form.last_name} onChange={updateField("last_name")} required />
                  </div>
                  <Field label="Email Address" id="email" type="email" placeholder="person@example.com" value={form.email} onChange={updateField("email")} required />
                  <Field label="Phone Number" id="phone" type="tel" placeholder="+1 555 000 0000" value={form.phone} onChange={updateField("phone")} required />
                  <Field label="Company Name" id="company_name" placeholder="Example Company" value={form.company_name} onChange={updateField("company_name")} required />

                  {error && (
                    <div className="flex items-center gap-2 p-3 bg-red-50 border border-red-200 rounded-lg">
                      <svg className="w-4 h-4 text-red-500 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                      </svg>
                      <p className="text-sm text-red-700">{error}</p>
                    </div>
                  )}

                  <button
                    onClick={startCall}
                    disabled={callState === "connecting"}
                    className="w-full flex items-center justify-center gap-2.5 py-3.5 px-6 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400
                      text-white font-semibold text-sm transition-all shadow-sm hover:shadow-md disabled:cursor-not-allowed"
                  >
                    {callState === "connecting" ? (
                      <>
                        <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                        Connecting to {AGENT_NAME}…
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                          <path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 006.105 6.105l.774-1.548a1 1 0 011.059-.54l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" />
                        </svg>
                        Start AI Call with {AGENT_NAME}
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Right: info panel */}
            <div className="lg:col-span-2 space-y-4">
              <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5">
                <h3 className="text-sm font-semibold text-gray-800 mb-3">How it works</h3>
                <ol className="space-y-3">
                  {[
                    { step: "1", text: "Fill in lead info and click Start — a DB row is created or matched automatically." },
                    { step: "2", text: `${AGENT_NAME} connects directly in your browser via WebRTC — no phone call needed.` },
                    { step: "3", text: "All 4 scheduling tools work live: check availability, book, cancel, reschedule." },
                    { step: "4", text: "HubSpot context is fetched automatically before the call starts." },
                  ].map(({ step, text }) => (
                    <li key={step} className="flex gap-3 text-sm text-gray-600">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-700 font-bold text-xs flex items-center justify-center flex-shrink-0 mt-0.5">
                        {step}
                      </span>
                      {text}
                    </li>
                  ))}
                </ol>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4">
                <p className="text-xs font-semibold text-amber-700 uppercase tracking-wider mb-1">Browser permission</p>
                <p className="text-sm text-amber-800">Make sure your browser has microphone access enabled for this site before starting.</p>
              </div>
            </div>
          </div>
        ) : (
          /* ── Active call view ──────────────────────────────────────────────── */
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            {/* Left: call status */}
            <div className="lg:col-span-2 space-y-4">
              {/* Status card */}
              <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="bg-gradient-to-br from-gray-900 to-gray-800 p-6 text-center">
                  {/* Avatar */}
                  <div className="w-16 h-16 rounded-full bg-blue-600 flex items-center justify-center mx-auto mb-4 shadow-lg">
                    <span className="text-2xl font-bold text-white">A</span>
                  </div>
                  <p className="text-white font-bold text-lg">{AGENT_NAME}</p>
                  <p className="text-gray-400 text-xs mt-0.5">{BUSINESS_NAME} AI Agent</p>

                  <div className="mt-5">
                    <Waveform active={isSpeaking} />
                  </div>

                  <div className="mt-4">
                    <StatusBadge status={status} />
                  </div>
                </div>

                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500 font-medium">Duration</span>
                    <span className="font-mono font-bold text-gray-900 text-base">{timer}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500 font-medium">Lead</span>
                    <span className="text-gray-700 font-medium">{form.first_name} {form.last_name}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500 font-medium">Company</span>
                    <span className="text-gray-700 font-medium truncate max-w-[140px]">{form.company_name}</span>
                  </div>
                  {leadId && (
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-gray-400">Lead ID</span>
                      <span className="text-gray-400 font-mono">{leadId.slice(0, 8)}…</span>
                    </div>
                  )}
                </div>
              </div>

              {/* End call button */}
              <button
                onClick={endCall}
                className="w-full flex items-center justify-center gap-2.5 py-3.5 px-6 rounded-xl bg-red-600 hover:bg-red-700
                  text-white font-bold text-sm transition-all shadow-sm hover:shadow-md"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 006.105 6.105l.774-1.548a1 1 0 011.059-.54l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" />
                </svg>
                End Call
              </button>
            </div>

            {/* Right: transcript */}
            <div className="lg:col-span-3">
              <div className="bg-white rounded-2xl border border-gray-200 shadow-sm h-full flex flex-col" style={{ minHeight: 480 }}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-800">Live Transcript</h2>
                    <p className="text-xs text-gray-400">Updates in real time</p>
                  </div>
                  <span className="flex items-center gap-1.5 text-xs text-green-600 font-semibold">
                    <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse inline-block" />
                    Live
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  {transcripts.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-center py-12">
                      <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center mb-3">
                        <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                        </svg>
                      </div>
                      <p className="text-sm text-gray-400">Waiting for conversation to begin…</p>
                    </div>
                  ) : (
                    transcripts.map((entry, i) => <Bubble key={i} entry={entry} />)
                  )}
                  <div ref={transcriptEndRef} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
