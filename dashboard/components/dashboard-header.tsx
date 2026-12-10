"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Button } from "@/components/ui/button"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { DashboardDatePicker } from "@/components/dashboard-date-picker"
import { cn } from "@/lib/utils"

const pathLabels: Record<string, string> = {
  dashboard: "Dashboard",
  conversations: "Conversations",
  "sales-pipeline": "Sales Pipeline",
  contacts: "Contacts",
  settings: "Settings",
  integrations: "Integrations",
  "ai-agents": "AI Agents",
  board: "Board",
  kanban: "Kanban",
  general: "General",
  members: "Members",
  "sub-accounts": "Sub-accounts",
  support: "Support",
  "api-keys": "API Keys",
  analytics: "Analytics",
  campaigns: "Campaigns",
}

function getBreadcrumbs(pathname: string): { href: string; label: string }[] {
  const segments = pathname.split("/").filter(Boolean)
  const crumbs: { href: string; label: string }[] = []
  let acc = ""
  for (const segment of segments) {
    acc += `/${segment}`
    const label = pathLabels[segment] ?? segment.replace(/-/g, " ")
    crumbs.push({ href: acc, label })
  }
  // Lead with the business name as root breadcrumb
  if (crumbs.length > 0) {
    return [{ href: "/dashboard", label: "{BUSINESS_NAME}" }, ...crumbs]
  }
  // If we're on the main dashboard route, just show the business name once.
  if (pathname === "/dashboard") {
    return [{ href: "/dashboard", label: "{BUSINESS_NAME}" }]
  }
  return crumbs
}

function DashboardHeaderInner({
  className,
  breadcrumbOverrides,
}: {
  className?: string
  breadcrumbOverrides?: { href: string; label: string }[]
}) {
  const pathname = usePathname()
  const router = useRouter()
  const searchParams = useSearchParams()
  const crumbs = breadcrumbOverrides ?? getBreadcrumbs(pathname)
  const hasDateFilter = searchParams.has("from") || searchParams.has("to")

  function clearFilters() {
    const params = new URLSearchParams(searchParams.toString())
    params.delete("from")
    params.delete("to")
    const q = params.toString()
    router.push(pathname + (q ? `?${q}` : ""))
  }

  return (
    <header
      className={cn(
        "flex h-14 shrink-0 items-center gap-4 border-b bg-background px-6 md:rounded-t-xl",
        className
      )}
    >
      <SidebarTrigger className="-ml-1" />
      <Breadcrumb>
        <BreadcrumbList>
          {crumbs.map((crumb, i) => (
            <React.Fragment key={`${crumb.href}-${i}`}>
              <BreadcrumbItem>
                {i === crumbs.length - 1 ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link href={crumb.href}>{crumb.label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {i < crumbs.length - 1 && <BreadcrumbSeparator />}
            </React.Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex items-center gap-2">
        {!pathname.includes("sales-pipeline") && (
          <>
            <DashboardDatePicker />
            {hasDateFilter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 shrink-0 text-xs font-medium text-slate-600 hover:text-slate-900"
            onClick={clearFilters}
          >
            Clear filters
          </Button>
        )}
          </>
        )}
      </div>
    </header>
  )
}

export function DashboardHeader(
  props: {
    className?: string
    breadcrumbOverrides?: { href: string; label: string }[]
  }
) {
  return (
    <React.Suspense
      fallback={
        <header
          className={cn(
            "flex h-14 shrink-0 items-center gap-4 border-b bg-background px-6 md:rounded-t-xl",
            props.className
          )}
        >
          <SidebarTrigger className="-ml-1" />
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbPage>…</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <div className="ml-auto flex items-center gap-2">
            <div className="h-9 w-[240px] animate-pulse rounded-full bg-muted/50" />
          </div>
        </header>
      }
    >
      <DashboardHeaderInner {...props} />
    </React.Suspense>
  )
}
