"use client"

import { Building2 } from "lucide-react"

export function SubaccountDropdown() {
  return (
    <div className="flex items-center gap-2 p-2 bg-muted/50 rounded-md border border-border/50 transition-all duration-200 hover:bg-muted">
      <Building2 className="w-4 h-4 text-muted-foreground" />
      <span className="text-sm font-medium text-foreground">Organization</span>
    </div>
  )
}
