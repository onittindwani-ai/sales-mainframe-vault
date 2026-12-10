"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import {
  Search,
  Plus,
  Calendar,
} from "lucide-react"
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { DashboardHeader } from "@/components/dashboard-header"
import { LEADLIST_6_SEGMENT_A } from "@/lib/campaigns-config"

const SEGMENT_A_SLUG = "segment-a"
const SEGMENT_A_NAME = "{CUSTOMER_TYPE} Segment A"

function CampaignsPageContent() {
  const searchParams = useSearchParams()
  const fromParam = searchParams.get("from")
  const toParam = searchParams.get("to")

  const [searchQuery, setSearchQuery] = React.useState("")

  const campaign = {
    id: SEGMENT_A_SLUG,
    name: SEGMENT_A_NAME,
    status: "active" as const,
    leadlist_used: LEADLIST_6_SEGMENT_A,
  }

  const filteredCampaigns = campaign.name.toLowerCase().includes(searchQuery.toLowerCase())
    ? [campaign]
    : []

  const reportHref = fromParam && toParam
    ? `/campaigns/${SEGMENT_A_SLUG}?from=${encodeURIComponent(fromParam)}&to=${encodeURIComponent(toParam)}`
    : `/campaigns/${SEGMENT_A_SLUG}`

  return (
    <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-background">
      <DashboardHeader />
      <div className="flex flex-col md:flex-row items-center justify-between gap-4 mt-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Campaigns</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Track and manage your multi-channel outreach campaigns.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search campaigns..."
              className="pl-9 w-[200px] md:w-[300px] h-10 rounded-xl"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <Button className="rounded-xl bg-slate-900 text-white hover:bg-slate-800" disabled>
            <Plus className="h-4 w-4 mr-2" />
            New Campaign
          </Button>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {filteredCampaigns.map((c) => (
          <Card
            key={c.id}
            className="border-slate-100 shadow-sm overflow-hidden rounded-2xl group hover:shadow-md transition-all"
          >
            <CardHeader className="pb-4">
              <div className="flex items-center justify-between mb-2">
                <Badge
                  variant="secondary"
                  className={cn(
                    "rounded-lg font-bold text-[10px] uppercase tracking-tighter border-none",
                    c.status === "active" ? "bg-green-50 text-green-600" : "bg-slate-100 text-slate-500"
                  )}
                >
                  {c.status}
                </Badge>
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Calendar className="h-3 w-3" />
                  List: {c.leadlist_used}
                </div>
              </div>
              <CardTitle className="text-lg font-bold group-hover:text-blue-600 transition-colors">
                {c.name}
              </CardTitle>
              <CardDescription className="text-xs uppercase tracking-widest font-bold text-slate-400">
                Leadlist-scoped
              </CardDescription>
            </CardHeader>
            <CardFooter className="bg-slate-50/50 p-4">
              <Button variant="outline" className="flex-1 rounded-xl text-xs font-bold h-9" asChild>
                <Link href={reportHref}>View Reports</Link>
              </Button>
            </CardFooter>
          </Card>
        ))}
      </div>
    </div>
  )
}

export default function CampaignsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-background">
          <div className="h-14 shrink-0 rounded-t-xl bg-muted/30 animate-pulse" />
          <div className="h-10 w-48 animate-pulse rounded bg-muted/50" />
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[1].map((i) => (
              <div key={i} className="h-64 animate-pulse rounded-2xl bg-muted/30" />
            ))}
          </div>
        </div>
      }
    >
      <CampaignsPageContent />
    </React.Suspense>
  )
}
