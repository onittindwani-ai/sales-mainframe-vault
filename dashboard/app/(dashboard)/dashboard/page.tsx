import React from "react"
import { TrendingUp } from "lucide-react"
import { getDashboardMetrics } from "@/app/actions/dashboard-metrics"
import { SectionCards } from "@/components/section-cards"
import { ChartAreaInteractive } from "@/components/chart-area-interactive"
import { DashboardHeader } from "@/components/dashboard-header"
import { CampaignTypeFilter } from "@/components/campaign-type-filter"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import Link from "next/link"
import type { LeadTypeFilter } from "@/app/actions/sales-pipeline"

export const dynamic = "force-dynamic"

function toLocalDateString(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams?: { from?: string; to?: string; leadType?: string } | Promise<{ from?: string; to?: string; leadType?: string }>
}) {
  const resolved = searchParams instanceof Promise ? await searchParams : searchParams ?? {}
  const params = resolved as { from?: string; to?: string; leadType?: string }
  const today = new Date()
  const thirtyDaysAgo = new Date(today)
  thirtyDaysAgo.setDate(today.getDate() - 30)

  const fromDate = params.from ?? toLocalDateString(thirtyDaysAgo)
  const toDate = params.to ?? toLocalDateString(today)
  const leadType = (params.leadType ?? "all") as LeadTypeFilter

  const metrics = await getDashboardMetrics(fromDate, toDate, leadType)

  return (
    <>
      <DashboardHeader />
      <div className="flex flex-1 flex-col">
        <div className="@container/main flex flex-1 flex-col gap-2">
          <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
            <div className="px-4 lg:px-6">
              <React.Suspense fallback={<div className="h-10 w-64 animate-pulse rounded-xl bg-slate-100" />}>
                <CampaignTypeFilter currentLeadType={leadType} />
              </React.Suspense>
            </div>
            <SectionCards metrics={metrics} leadType={leadType} />
            <div className="px-4 lg:px-6">
              <ChartAreaInteractive initialTrends={metrics.trends} />
            </div>
            <div className="px-4 lg:px-6">
              <Card>
                <CardHeader>
                  <CardTitle>Hot Leads</CardTitle>
                  <CardDescription>
                    Leads with the highest engagement score
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {metrics.hotLeads.length === 0 ? (
                      <p className="py-4 text-center text-sm text-muted-foreground">
                        No high-engagement leads found.
                      </p>
                    ) : (
                      metrics.hotLeads.map((lead) => (
                        <Link
                          key={lead.id}
                          href={`/sales-pipeline?leadId=${lead.id}`}
                          className="flex items-center gap-4 p-2 rounded-lg hover:bg-slate-50 transition-colors group"
                        >
                          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 group-hover:bg-primary/20 transition-colors">
                            <TrendingUp className="h-4 w-4 text-primary" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-900">
                              {lead.contact_name}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {lead.company_name}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-xs text-muted-foreground">
                              Score
                            </span>
                            <span className="text-sm font-semibold text-slate-900">
                              {lead.engagement_score}
                            </span>
                          </div>
                        </Link>
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}