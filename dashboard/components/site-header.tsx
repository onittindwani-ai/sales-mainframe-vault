"use client"

import { Separator } from "@/components/ui/separator"

export function SiteHeader({ title = "Dashboard" }: { title?: string }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4 lg:px-6">
      <div className="flex w-full items-center gap-2">
        <Separator
          orientation="vertical"
          className="mx-1 data-[orientation=vertical]:h-4"
        />
        <h1 className="text-base font-medium truncate">{title}</h1>
      </div>
    </header>
  )
}
