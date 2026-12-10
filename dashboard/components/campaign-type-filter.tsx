"use client"

import * as React from "react"
import { useRouter, usePathname, useSearchParams } from "next/navigation"
import { cn } from "@/lib/utils"
import type { LeadTypeFilter } from "@/app/actions/sales-pipeline"

const OPTIONS: { value: LeadTypeFilter; label: string }[] = [
  { value: "all", label: "All Campaigns" },
  { value: "mql", label: "MQL Campaign" },
  { value: "cold", label: "Cold Outreach" },
]

export function CampaignTypeFilter({ currentLeadType }: { currentLeadType: LeadTypeFilter }) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()

  function handleSelect(value: LeadTypeFilter) {
    const params = new URLSearchParams(searchParams.toString())
    if (value === "all") {
      params.delete("leadType")
    } else {
      params.set("leadType", value)
    }
    router.push(pathname + (params.toString() ? `?${params.toString()}` : ""))
  }

  return (
    <div className="flex items-center gap-1 rounded-xl bg-slate-100/80 p-1 w-fit">
      {OPTIONS.map((opt) => (
        <button
          key={opt.value}
          onClick={() => handleSelect(opt.value)}
          className={cn(
            "rounded-lg px-4 py-1.5 text-sm font-medium transition-all",
            currentLeadType === opt.value
              ? "bg-white shadow-sm text-slate-900"
              : "text-slate-500 hover:text-slate-700"
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
