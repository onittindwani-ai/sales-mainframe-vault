"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { BUSINESS_NAME } from "@/lib/branding";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: "📊" },
  { href: "/leads", label: "Leads", icon: "👥" },
  { href: "/conversations", label: "Conversations", icon: "💬" },
  { href: "/sequences/sms", label: "SMS Sequences", icon: "📱" },
  { href: "/sequences/email", label: "Email Sequences", icon: "📧" },
  { href: "/campaign-config", label: "Campaign Config", icon: "🎯" },
  { href: "/cadence", label: "Cadence", icon: "📅" },
  { href: "/prompt-templates", label: "Prompt Templates", icon: "🤖" },
  { href: "/logs", label: "Logs", icon: "📋" },
  { href: "/webrtc", label: "AI Caller Test", icon: "🎙️" },
];

export function Nav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const navLinks = (
    <nav className="flex flex-col gap-1 p-4">
      <div className="mb-4 px-2">
        <span className="text-xs font-bold uppercase tracking-widest text-gray-400">
          {BUSINESS_NAME} MQL
        </span>
      </div>
      {NAV_ITEMS.map((item) => {
        const active = pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={() => setOpen(false)}
            className={cn(
              "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
              active
                ? "bg-blue-600 text-white"
                : "text-gray-700 hover:bg-gray-100"
            )}
          >
            <span>{item.icon}</span>
            {item.label}
          </Link>
        );
      })}
      <div className="mt-auto pt-4 border-t border-gray-200">
        <form action="/admin/api/auth/logout" method="POST">
          <button
            type="submit"
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-gray-500 hover:bg-gray-100 transition-colors"
          >
            <span>🚪</span>
            Logout
          </button>
        </form>
      </div>
    </nav>
  );

  return (
    <>
      {/* Mobile top bar */}
      <div className="lg:hidden flex items-center justify-between px-4 py-3 bg-white border-b border-gray-200 sticky top-0 z-30">
        <span className="font-bold text-gray-800">{BUSINESS_NAME} MQL</span>
        <button
          onClick={() => setOpen(!open)}
          className="p-2 rounded-md text-gray-600 hover:bg-gray-100"
          aria-label="Toggle menu"
        >
          {open ? "✕" : "☰"}
        </button>
      </div>

      {/* Mobile drawer */}
      {open && (
        <div className="lg:hidden fixed inset-0 z-20 bg-black/40" onClick={() => setOpen(false)}>
          <div
            className="absolute left-0 top-0 h-full w-64 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {navLinks}
          </div>
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="hidden lg:flex flex-col w-56 shrink-0 bg-white border-r border-gray-200 min-h-screen sticky top-0 h-screen">
        {navLinks}
      </aside>
    </>
  );
}
