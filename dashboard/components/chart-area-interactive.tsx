"use client"

import * as React from "react"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"

import { getDashboardMetrics, type OutreachTrend } from "@/app/actions/dashboard-metrics"
import { useIsMobile } from "@/hooks/use-mobile"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

const chartConfig = {
  calls_sent: {
    label: "Calls",
    color: "hsl(var(--chart-1))",
  },
  emails_sent: {
    label: "Emails",
    color: "hsl(var(--chart-2))",
  },
  sms_sent: {
    label: "SMS",
    color: "hsl(var(--chart-3))",
  },
  appointments_booked: {
    label: "Appointments",
    color: "hsl(var(--chart-4))",
  },
} satisfies ChartConfig

export function ChartAreaInteractive({
  initialTrends,
}: {
  initialTrends: OutreachTrend[]
}) {
  const [mounted, setMounted] = React.useState(false)
  const isMobile = useIsMobile()
  // "30d" matches the 30-day initial data fetched server-side
  const [timeRange, setTimeRange] = React.useState("30d")
  const [trends, setTrends] = React.useState<OutreachTrend[]>(initialTrends)
  const [loading, setLoading] = React.useState(false)
  const isFirstRender = React.useRef(true)

  React.useEffect(() => {
    setMounted(true)
  }, [])

  React.useEffect(() => {
    if (isMobile) setTimeRange("7d")
  }, [isMobile])

  React.useEffect(() => {
    // Skip the initial mount — initialTrends already covers 30d
    if (isFirstRender.current && timeRange === "30d") {
      isFirstRender.current = false
      return
    }
    isFirstRender.current = false

    async function fetchTrends() {
      setLoading(true)
      try {
        const days = timeRange === "90d" ? 90 : timeRange === "7d" ? 7 : 30
        const end = new Date()
        const start = new Date()
        start.setDate(end.getDate() - days)
        const data = await getDashboardMetrics(
          start.toISOString().split("T")[0],
          end.toISOString().split("T")[0]
        )
        setTrends(data.trends)
      } finally {
        setLoading(false)
      }
    }
    fetchTrends()
  }, [timeRange])

  // Render chart and Select only after mount to avoid hydration mismatch (Radix/Chart generate IDs that differ server vs client)
  if (!mounted) {
    return (
      <Card className="@container/card">
        <CardHeader>
          <CardTitle>Outreach Performance</CardTitle>
          <CardDescription>
            <span className="@[540px]/card:block hidden">
              Calls, emails, and SMS sent over time
            </span>
            <span className="@[540px]/card:hidden">Outreach over time</span>
          </CardDescription>
        </CardHeader>
        <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
          <div className="aspect-auto h-[250px] w-full flex items-center justify-center text-muted-foreground text-sm">
            Loading chart…
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className="@container/card">
      <CardHeader className="relative">
        <CardTitle>Outreach Performance</CardTitle>
        <CardDescription>
          <span className="@[540px]/card:block hidden">
            Calls, emails, and SMS sent over time
          </span>
          <span className="@[540px]/card:hidden">Outreach over time</span>
        </CardDescription>
        <div className="absolute right-4 top-4">
          <ToggleGroup
            type="single"
            value={timeRange}
            onValueChange={setTimeRange}
            variant="outline"
            className="@[767px]/card:flex hidden gap-1"
          >
            <ToggleGroupItem value="90d" className="h-8 px-2.5">
              3 mo
            </ToggleGroupItem>
            <ToggleGroupItem value="30d" className="h-8 px-2.5">
              30 d
            </ToggleGroupItem>
            <ToggleGroupItem value="7d" className="h-8 px-2.5">
              7 d
            </ToggleGroupItem>
          </ToggleGroup>
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger
              className="@[767px]/card:hidden flex w-40"
              aria-label="Select a value"
            >
              <SelectValue placeholder="Last 30 days" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="90d" className="rounded-lg">
                Last 3 months
              </SelectItem>
              <SelectItem value="30d" className="rounded-lg">
                Last 30 days
              </SelectItem>
              <SelectItem value="7d" className="rounded-lg">
                Last 7 days
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="px-2 pt-4 sm:px-6 sm:pt-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-[250px] w-full"
        >
          <AreaChart data={loading ? [] : trends}>
            <defs>
              <linearGradient id="fillCalls" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-calls_sent)"
                  stopOpacity={0.8}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-calls_sent)"
                  stopOpacity={0.1}
                />
              </linearGradient>
              <linearGradient id="fillEmails" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-emails_sent)"
                  stopOpacity={0.8}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-emails_sent)"
                  stopOpacity={0.1}
                />
              </linearGradient>
              <linearGradient id="fillSms" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor="var(--color-sms_sent)"
                  stopOpacity={0.8}
                />
                <stop
                  offset="95%"
                  stopColor="var(--color-sms_sent)"
                  stopOpacity={0.1}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={32}
              tickFormatter={(value) =>
                new Date(value).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })
              }
            />
            <YAxis hide domain={[0, "auto"]} />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  labelFormatter={(value) =>
                    new Date(value).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })
                  }
                  indicator="dot"
                />
              }
            />
            <Area
              dataKey="calls_sent"
              type="monotone"
              fill="url(#fillCalls)"
              stroke="var(--color-calls_sent)"
              stackId="a"
            />
            <Area
              dataKey="emails_sent"
              type="monotone"
              fill="url(#fillEmails)"
              stroke="var(--color-emails_sent)"
              stackId="a"
            />
            <Area
              dataKey="sms_sent"
              type="monotone"
              fill="url(#fillSms)"
              stroke="var(--color-sms_sent)"
              stackId="a"
            />
            <Area
              dataKey="appointments_booked"
              type="monotone"
              stroke="var(--color-appointments_booked)"
              fillOpacity={0}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}
