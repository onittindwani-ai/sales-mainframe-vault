import { TrendingUpIcon, Users, Calendar, Phone, Mail, DollarSign } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { type DashboardMetrics } from "@/app/actions/dashboard-metrics"
import type { LeadTypeFilter } from "@/app/actions/sales-pipeline"

const LEAD_TYPE_LABELS: Record<string, string> = {
  mql: "MQL Campaign",
  cold: "Cold Outreach",
}

export function SectionCards({ metrics, leadType }: { metrics: DashboardMetrics; leadType?: LeadTypeFilter }) {
  const callConvRate =
    metrics.calls.total > 0
      ? Math.round((metrics.calls.appointments / metrics.calls.total) * 100)
      : 0
  const emailConvRate =
    metrics.emails.total > 0
      ? Math.round((metrics.emails.appointments / metrics.emails.total) * 100)
      : 0

  const totalCallCostDollars = (metrics.calls.costCents || 0) / 100
  const callMinutesFormatted = Number(metrics.calls.minutes ?? 0).toFixed(2)
  const callCostFormatted = totalCallCostDollars.toFixed(2)

  const cards = [
    {
      title: "Total Leads",
      value: metrics.totalLeads.toLocaleString(),
      badge: null,
      footerMain: "Active in selected period",
      footerSub: "Across all campaigns",
      icon: Users,
    },
    {
      title: "Total Appointments",
      value: metrics.totalAppointments.toLocaleString(),
      badge: null,
      footerMain: "Confirmed bookings",
      footerSub: "Calls + emails + SMS combined",
      icon: Calendar,
    },
    {
      title: "Calls Sent",
      value: metrics.calls.total.toLocaleString(),
      badge: callConvRate > 0 ? `${callConvRate}%` : null,
      footerMain: `${metrics.calls.appointments} appointments booked`,
      footerSub: "Via AI voice calls",
      icon: Phone,
    },
    {
      title: "Emails Sent",
      value: metrics.emails.total.toLocaleString(),
      badge: emailConvRate > 0 ? `${emailConvRate}%` : null,
      footerMain: `${metrics.emails.appointments} appointments booked`,
      footerSub: `${metrics.sms.total.toLocaleString()} SMS also sent`,
      icon: Mail,
    },
    {
      title: "Call Minutes & Cost",
      value: `${callMinutesFormatted} min`,
      badge: null,
      footerMain: `Total call spend: $${callCostFormatted}`,
      footerSub: "Real-time Retell billing",
      icon: DollarSign,
    },
  ]

  const filterLabel = leadType && leadType !== "all" ? LEAD_TYPE_LABELS[leadType] : null

  return (
    <div className="flex flex-col gap-3 px-4 lg:px-6">
      {filterLabel && (
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-widest text-slate-400">Filtered by:</span>
          <Badge variant="outline" className={leadType === "mql" ? "border-blue-200 bg-blue-50 text-blue-700 text-xs font-bold" : "border-orange-200 bg-orange-50 text-orange-700 text-xs font-bold"}>
            {filterLabel}
          </Badge>
        </div>
      )}
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {cards.map((card) => (
        <Card
          key={card.title}
          className="@container/card bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card"
        >
          <CardHeader className="relative">
            <CardDescription className="flex items-center gap-1.5">
              <card.icon className="size-3.5" />
              {card.title}
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
              {card.value}
            </CardTitle>
            {card.badge && (
              <div className="absolute right-4 top-4">
                <Badge variant="outline" className="flex gap-1 rounded-lg text-xs">
                  <TrendingUpIcon className="size-3" />
                  {card.badge}
                </Badge>
              </div>
            )}
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1 text-sm">
            <div className="line-clamp-1 font-medium">{card.footerMain}</div>
            <div className="text-muted-foreground">{card.footerSub}</div>
          </CardFooter>
        </Card>
      ))}
    </div>
    </div>
  )
}
