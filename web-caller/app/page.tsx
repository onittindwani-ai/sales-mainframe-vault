"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { AGENT_NAME, BUSINESS_NAME } from "./branding";

type Phase = "form" | "connecting" | "active";

interface Transcript {
  role: "agent" | "user";
  text: string;
  isFinal: boolean;
}

// ── Waveform ──────────────────────────────────────────────────────────────────

function Waveform({ speaking }: { speaking: boolean }) {
  const heights = [3, 5, 8, 6, 10, 7, 9, 4, 8, 6, 10, 5, 7, 4, 3];
  return (
    <div className="flex items-center justify-center gap-[3px] h-10">
      {heights.map((h, i) => (
        <span
          key={i}
          className="block w-[3px] rounded-full bg-blue-500"
          style={{
            height: speaking ? `${h * 3.2}px` : "3px",
            animation: speaking ? `wave ${0.7 + i * 0.06}s ease-in-out ${i * 0.04}s infinite alternate` : "none",
            transition: "height 0.3s ease",
          }}
        />
      ))}
    </div>
  );
}

// ── Timer ─────────────────────────────────────────────────────────────────────

function useTimer(active: boolean) {
  const [s, setS] = useState(0);
  const id = useRef<ReturnType<typeof setInterval>>();
  useEffect(() => {
    if (active) { setS(0); id.current = setInterval(() => setS(n => n + 1), 1000); }
    else clearInterval(id.current);
    return () => clearInterval(id.current);
  }, [active]);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ── Main ──────────────────────────────────────────────────────────────────────

export default function CallerPage() {
  const [phase, setPhase]    = useState<Phase>("form");
  const [status, setStatus]  = useState("");
  const [transcripts, setTx] = useState<Transcript[]>([]);
  const [error, setError]    = useState("");
  const [form, setForm]      = useState({ first_name: "", last_name: "", email: "", phone: "", company_name: "", caller_type: "mql", deal_lost_reason: "", close_date: "" });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const session = useRef<any>(null);
  const bottom  = useRef<HTMLDivElement>(null);
  const timer   = useTimer(phase === "active");

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [transcripts]);

  const reset = useCallback(() => {
    session.current = null;
    setPhase("form"); setStatus(""); setTx([]); setError("");
  }, []);

  const endCall = useCallback(async () => {
    try { if (session.current) await session.current.leaveCall(); } catch { /* noop */ }
    reset();
  }, [reset]);

  const set = (k: keyof typeof form) => (v: string) => {
    setForm(f => ({ ...f, [k]: v }));
    setError("");
  };

  async function startCall() {
    const { first_name, last_name, email, phone, company_name, caller_type } = form;
    if (!first_name || !last_name || !email || !phone || !company_name) { setError("All required fields must be filled in."); return; }
    if (!caller_type) { setError("Please select a caller type."); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError("Enter a valid email address."); return; }

    setError(""); setPhase("connecting");

    try {
      // Confirm mic permission AND keep the stream alive so the device stays warm
      // when the SDK acquires it. Stopping tracks right before SDK grabs them can
      // cause a cold-start silent buffer on Chrome/macOS.
      let warmupStream: MediaStream | null = null;
      try {
        warmupStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch {
        throw new Error("Microphone access denied. Please allow mic access in your browser settings and try again.");
      }

      const res  = await fetch("/api/webrtc/start-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json() as { success: boolean; joinUrl?: string; error?: string };
      if (!data.success || !data.joinUrl) {
        warmupStream?.getTracks().forEach(t => t.stop());
        throw new Error(data.error ?? "No joinUrl returned.");
      }

      const { UltravoxSession } = await import("ultravox-client");
      const s = new UltravoxSession();
      session.current = s;

      s.addEventListener("status", () => {
        const st: string = (s.status ?? "").toString();
        // eslint-disable-next-line no-console
        console.log("[UV status]", st, "| micMuted:", s.isMicMuted);
        setStatus(st);
        if (/disconnect|ended/i.test(st)) reset();
      });

      s.addEventListener("transcripts", () => {
        const raw: Array<{ speaker?: string; role?: string; text?: string; isFinal?: boolean }> =
          s.transcripts ?? [];
        setTx(
          raw
            .filter(t => t.text)
            .map(t => ({
              role: t.speaker === "agent" || t.role === "agent" ? "agent" : "user",
              text: t.text ?? "",
              isFinal: t.isFinal ?? true,
            })),
        );
      });

      try {
        await s.joinCall(data.joinUrl);
        // SDK has connected — stop warmup tracks now (device stays active via SDK's own capture)
        warmupStream?.getTracks().forEach(t => t.stop());
        warmupStream = null;
        // Explicitly unmute mic in case SDK or agent config started it muted
        // eslint-disable-next-line no-console
        console.log("[UV after join] isMicMuted:", s.isMicMuted, "status:", s.status?.toString());
        if (s.isMicMuted) {
          s.unmuteMic();
          // eslint-disable-next-line no-console
          console.log("[UV] mic was muted — unmuted it");
        }
      } catch (e) {
        warmupStream?.getTracks().forEach(t => t.stop());
        throw e;
      }

      setPhase("active");

    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("form");
    }
  }

  const statusLower = status.toLowerCase();
  const isSpeaking  = statusLower.includes("speaking");
  const isListening = statusLower.includes("listening") || statusLower.includes("thinking");

  const statusLabel = isSpeaking ? `${AGENT_NAME} is speaking` : isListening ? "Listening…" : phase === "connecting" ? "Connecting…" : "Connected";
  const dotColor    = isSpeaking ? "bg-blue-500" : isListening ? "bg-emerald-500" : "bg-gray-400";
  const labelColor  = isSpeaking ? "text-blue-600" : isListening ? "text-emerald-600" : "text-gray-500";

  return (
    <main className="min-h-screen bg-gray-50 flex flex-col">
      {/* ── Top bar ── */}
      <header className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center shadow-sm">
            <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
              <path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 006.105 6.105l.774-1.548a1 1 0 011.059-.54l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" />
            </svg>
          </div>
          <div>
            <p className="text-gray-900 font-bold text-sm leading-none">{BUSINESS_NAME}</p>
            <p className="text-gray-400 text-[11px] mt-0.5">AI Caller — WebRTC Test Lab</p>
          </div>
        </div>
      </header>

      {/* ── Body ── */}
      <div className="flex-1 flex items-center justify-center px-4 py-10">
        {phase === "form" || phase === "connecting" ? (
          /* ───── FORM STATE ───── */
          <div className="w-full max-w-md">
            <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
              <div className="px-6 py-5 border-b border-gray-100">
                <h2 className="text-gray-900 font-semibold text-base">Start a test call</h2>
                <p className="text-gray-500 text-[13px] mt-0.5">Fill in lead info — {AGENT_NAME} will connect live in your browser</p>
              </div>

              <div className="p-6 space-y-4">
                {/* Caller type */}
                <label className="block">
                  <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider block mb-1.5">
                    Caller Type <span className="text-red-500">*</span>
                  </span>
                  <select
                    value={form.caller_type}
                    onChange={e => set("caller_type")(e.target.value)}
                    className="w-full bg-white border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm text-gray-900
                      focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
                  >
                    <option value="mql">MQL Caller</option>
                    <option value="closed_lost">Closed Lost Caller</option>
                  </select>
                </label>

                {/* Name row */}
                <div className="grid grid-cols-2 gap-3">
                  {(["first_name", "last_name"] as const).map(k => (
                    <label key={k} className="block">
                      <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider block mb-1.5">
                        {k === "first_name" ? "First name" : "Last name"} <span className="text-red-500">*</span>
                      </span>
                      <input
                        value={form[k]}
                        onChange={e => set(k)(e.target.value)}
                        placeholder={k === "first_name" ? "John" : "Smith"}
                        className="w-full bg-white border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400
                          focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
                      />
                    </label>
                  ))}
                </div>

                {[
                  { key: "email"        as const, label: "Email address",            type: "email", ph: "person@example.com" },
                  { key: "phone"        as const, label: "Phone number",             type: "tel",   ph: "+1 555 000 0000" },
                  { key: "company_name" as const, label: "Company name",             type: "text",  ph: "Example Company" },
                ].map(({ key, label, type, ph }) => (
                  <label key={key} className="block">
                    <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider block mb-1.5">
                      {label} <span className="text-red-500">*</span>
                    </span>
                    <input
                      type={type}
                      value={form[key]}
                      onChange={e => set(key)(e.target.value)}
                      placeholder={ph}
                      className="w-full bg-white border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400
                        focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
                    />
                  </label>
                ))}

                {/* Closed Lost extra fields */}
                {form.caller_type === "closed_lost" && (
                  <>
                    <label className="block">
                      <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider block mb-1.5">
                        Deal Lost Reason <span className="text-gray-400 font-normal">(optional)</span>
                      </span>
                      <input
                        type="text"
                        value={form.deal_lost_reason}
                        onChange={e => set("deal_lost_reason")(e.target.value)}
                        placeholder="e.g. Bad Timing, Budgetary Constraints"
                        className="w-full bg-white border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400
                          focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider block mb-1.5">
                        Close / Last Contact Date <span className="text-gray-400 font-normal">(optional)</span>
                      </span>
                      <input
                        type="date"
                        value={form.close_date}
                        onChange={e => set("close_date")(e.target.value)}
                        className="w-full bg-white border border-gray-200 rounded-lg px-3.5 py-2.5 text-sm text-gray-900 placeholder-gray-400
                          focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 transition"
                      />
                    </label>
                  </>
                )}

                {error && (
                  <div className="flex items-start gap-2.5 p-3 bg-red-50 border border-red-200 rounded-lg">
                    <svg className="w-4 h-4 text-red-500 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                    </svg>
                    <p className="text-sm text-red-600">{error}</p>
                  </div>
                )}

                <button
                  onClick={startCall}
                  disabled={phase === "connecting"}
                  className="w-full flex items-center justify-center gap-2.5 py-3 rounded-xl font-semibold text-sm transition-all
                    bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-white shadow-sm"
                >
                  {phase === "connecting" ? (
                    <>
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      Connecting...
                    </>
                  ) : (
                    <>
                      <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                        <path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 006.105 6.105l.774-1.548a1 1 0 011.059-.54l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" />
                      </svg>
                      Start Call
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

        ) : (
          /* ───── ACTIVE CALL STATE ───── */
          <div className="w-full max-w-[820px] grid grid-cols-1 lg:grid-cols-5 gap-5 items-start">

            {/* Left — agent card */}
            <div className="lg:col-span-2 space-y-3">
              <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
                {/* Agent hero */}
                <div className="bg-gradient-to-br from-gray-50 to-gray-100 p-7 flex flex-col items-center text-center border-b border-gray-200">
                  <div className="relative mb-5">
                    <span
                      className={`absolute inset-0 rounded-full ${dotColor} opacity-20`}
                      style={{ animation: "pulse-ring 1.8s ease-out infinite" }}
                    />
                    <div className="w-16 h-16 rounded-full bg-blue-600 flex items-center justify-center shadow-md">
                      <span className="text-2xl font-black text-white">A</span>
                    </div>
                  </div>

                  <p className="text-gray-900 font-bold text-lg leading-none">{AGENT_NAME}</p>
                  <p className="text-gray-500 text-xs mt-1 mb-5">{BUSINESS_NAME} AI Agent</p>

                  <Waveform speaking={isSpeaking} />

                  <div className={`mt-4 flex items-center gap-2 text-[13px] font-semibold ${labelColor}`}>
                    <span
                      className={`w-2 h-2 rounded-full ${dotColor} flex-shrink-0`}
                      style={{ animation: "pulse 1.5s ease-in-out infinite" }}
                    />
                    {statusLabel}
                  </div>
                </div>

                {/* Stats */}
                <div className="divide-y divide-gray-100">
                  <div className="flex items-center justify-between px-5 py-3">
                    <span className="text-gray-500 text-xs font-medium">Duration</span>
                    <span className="font-mono text-gray-900 font-bold text-base tabular-nums">{timer}</span>
                  </div>
                  <div className="flex items-center justify-between px-5 py-3">
                    <span className="text-gray-500 text-xs font-medium">Caller</span>
                    <span className="text-gray-800 text-sm font-medium">{form.caller_type === "closed_lost" ? "Closed Lost" : "MQL"}</span>
                  </div>
                  <div className="flex items-center justify-between px-5 py-3">
                    <span className="text-gray-500 text-xs font-medium">Lead</span>
                    <span className="text-gray-800 text-sm font-medium">{form.first_name} {form.last_name}</span>
                  </div>
                  <div className="flex items-center justify-between px-5 py-3">
                    <span className="text-gray-500 text-xs font-medium">Company</span>
                    <span className="text-gray-800 text-sm font-medium truncate max-w-[140px]">{form.company_name}</span>
                  </div>
                </div>
              </div>

              <button
                onClick={endCall}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-bold text-sm
                  bg-red-600 hover:bg-red-700 text-white transition-all shadow-sm"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M2 3a1 1 0 011-1h2.153a1 1 0 01.986.836l.74 4.435a1 1 0 01-.54 1.06l-1.548.773a11.037 11.037 0 006.105 6.105l.774-1.548a1 1 0 011.059-.54l4.435.74a1 1 0 01.836.986V17a1 1 0 01-1 1h-2C7.82 18 2 12.18 2 5V3z" />
                </svg>
                End Call
              </button>
            </div>

            {/* Right — transcript */}
            <div className="lg:col-span-3">
              <div className="bg-white border border-gray-200 rounded-2xl shadow-sm flex flex-col" style={{ minHeight: 480, maxHeight: 560 }}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
                  <div>
                    <h2 className="text-gray-900 text-sm font-semibold">Live Transcript</h2>
                    <p className="text-gray-400 text-[11px] mt-0.5">Real-time conversation</p>
                  </div>
                  <span className="flex items-center gap-1.5 text-[11px] text-emerald-600 font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse inline-block" />
                    Live
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-4 min-h-0">
                  {transcripts.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-center py-10">
                      <div className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center mb-3">
                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                        </svg>
                      </div>
                      <p className="text-gray-400 text-sm">Waiting for {AGENT_NAME} to start…</p>
                    </div>
                  ) : (
                    transcripts.map((t, i) => {
                      const isAgent = t.role === "agent";
                      return (
                        <div key={i} className={`flex gap-2.5 ${isAgent ? "" : "flex-row-reverse"}`}>
                          <div className={`w-6 h-6 rounded-full flex-shrink-0 flex items-center justify-center text-[10px] font-bold text-white mt-0.5 ${isAgent ? "bg-blue-600" : "bg-gray-500"}`}>
                            {isAgent ? "A" : "Y"}
                          </div>
                          <div className={`max-w-[76%] ${isAgent ? "" : "flex flex-col items-end"}`}>
                            <p className={`text-[10px] font-semibold mb-1 ${isAgent ? "text-blue-600" : "text-gray-500"}`}>
                              {isAgent ? AGENT_NAME : "You"}
                            </p>
                            <div className={`px-3.5 py-2.5 rounded-2xl text-[13px] leading-relaxed ${
                              isAgent
                                ? "bg-gray-50 text-gray-800 rounded-tl-sm border border-gray-200"
                                : "bg-blue-600 text-white rounded-tr-sm"
                            } ${!t.isFinal ? "opacity-50" : ""}`}>
                              {t.text}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={bottom} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
