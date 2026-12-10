"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
  AreaChart,
  Area,
  LineChart,
  Line,
} from "recharts"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getComprehensiveAnalytics } from "@/app/actions/analytics"
import { getDashboardMetrics, type DashboardMetrics } from "@/app/actions/dashboard-metrics"
import {
  TrendingUp,
  Target,
  DollarSign,
  Phone,
  Mail,
  MessageSquare,
  Activity,
  BarChart3,
  PhoneCall,
  MailIcon,
  MessageCircle,
} from "lucide-react"
import { DashboardHeader } from "@/components/dashboard-header"
import { getDisplayStatusLabel, DISPLAY_STATUSES, STATUS_LABELS } from "@/app/lib/pipeline-statuses"
import { getCampaignName } from "@/lib/instantly-config"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const COLORS = ["#3b82f6", "#10b981", "#6366f1", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"]

/** Fixed order for Pipeline Summary (same as DISPLAY_STATUSES). */
const PIPELINE_ORDER = DISPLAY_STATUSES.map((s) => STATUS_LABELS[s] ?? s)

function AnalyticsContent() {
  const searchParams = useSearchParams()
  const fromParam = searchParams.get("from")
  const toParam = searchParams.get("to")

  const [data, setData] = React.useState<any>(null)
  const [loading, setLoading] = React.useState(true)
  const [dashboardMetrics, setDashboardMetrics] = React.useState<DashboardMetrics | null>(null)
  const [emailCampaignFilter, setEmailCampaignFilter] = React.useState<string>("")

  const handleEmailCampaignChange = React.useCallback((v: string) => {
    setEmailCampaignFilter((prev) => {
      const next = v === "all" ? "" : v
      return next === prev ? prev : next
    })
  }, [])

  const formatChartDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr + "Z")
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
    } catch {
      return dateStr
    }
  }

  const callsDailyChart = React.useMemo(() => {
    const arr = Array.isArray(data?.callsDaily) ? data.callsDaily : []
    return arr.map((d: any) => ({
      ...d,
      label: formatChartDate(d.date),
    }))
  }, [data?.callsDaily])

  const emailsDailyChart = React.useMemo(() => {
    const arr = Array.isArray(data?.emailsDaily) ? data.emailsDaily : []
    return arr.map((d: any) => ({
      ...d,
      label: formatChartDate(d.date),
      openRate: d.sent > 0 ? Math.round((d.opened / d.sent) * 100) : 0,
    }))
  }, [data?.emailsDaily])

  const smsDailyChart = React.useMemo(() => {
    const arr = Array.isArray(data?.smsDaily) ? data.smsDaily : []
    return arr.map((d: any) => ({
      ...d,
      label: formatChartDate(d.date),
      replyRate: d.sent > 0 ? Math.round((d.replied / d.sent) * 100) : 0,
    }))
  }, [data?.smsDaily])

  const pipelineData = React.useMemo(() => {
    const raw = Array.isArray(data?.pipeline) ? data.pipeline : []
    const byLabel = new Map<string, number>()
    raw.forEach((item: any) => {
      const label = getDisplayStatusLabel(item.stage ?? null)
      byLabel.set(label, (byLabel.get(label) || 0) + (item.count || 0))
    })
    const orderIndex = new Map(PIPELINE_ORDER.map((l, i) => [l, i]))
    return Array.from(byLabel.entries())
      .map(([stage, count]) => ({ stage, count, stageShort: stage }))
      .sort((a, b) => (orderIndex.get(a.stage) ?? 99) - (orderIndex.get(b.stage) ?? 99))
  }, [data?.pipeline])

  const emailMetricsForDisplay = React.useMemo(() => {
    const campaigns = Array.isArray(data?.instantlyCampaigns) ? data.instantlyCampaigns : []
    if (emailCampaignFilter && campaigns.length > 0) {
      const campaign = campaigns.find((c: any) => c.campaign_id === emailCampaignFilter)
      if (campaign) {
        return {
          sent: campaign.emails_sent_count ?? 0,
          opened: campaign.open_count_unique ?? campaign.open_count ?? 0,
          replied: campaign.reply_count_unique ?? campaign.reply_count ?? 0,
          clicks: campaign.link_click_count ?? 0,
          appointments: campaign.total_opportunities ?? 0,
        }
      }
    }
    return {
      sent: data?.emails?.sent ?? 0,
      opened: data?.emails?.opened ?? 0,
      replied: data?.emails?.replied ?? 0,
      clicks: data?.emails?.clicks ?? 0,
      appointments: data?.emails?.appointments ?? 0,
    }
  }, [data?.emails, data?.instantlyCampaigns, emailCampaignFilter])

  React.useEffect(() => {
    async function fetchAll() {
      setLoading(true)
      try {
        const [analyticsResult, dashboardResult] = await Promise.all([
          getComprehensiveAnalytics(fromParam || undefined, toParam || undefined),
          getDashboardMetrics(fromParam || undefined, toParam || undefined),
        ])
        setData(analyticsResult)
        setDashboardMetrics(dashboardResult)
      } catch (error) {
        console.error("Error fetching analytics:", error)
      } finally {
        setLoading(false)
      }
    }
    fetchAll()
  }, [fromParam, toParam])

  if (loading && !data) {
    return (
      <div className="p-4 space-y-4 animate-pulse">
        <div className="h-8 w-48 bg-muted rounded" />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Card className="h-[350px] bg-muted/50" />
          <Card className="h-[350px] bg-muted/50" />
          <Card className="h-[350px] bg-muted/50" />
        </div>
      </div>
    )
  }

  const callOutcomes = [
    { name: "Picked Up", value: data?.calls?.picked_up || 0 },
    { name: "Voicemail", value: data?.calls?.voicemails || 0 },
    { name: "Interested", value: data?.calls?.interested || 0 },
  ].filter((d) => d.value > 0)

  const emailFunnel = [
    { name: "Sent", value: emailMetricsForDisplay.sent },
    { name: "Opened", value: emailMetricsForDisplay.opened },
    { name: "Clicked", value: emailMetricsForDisplay.clicks },
    { name: "Replied", value: emailMetricsForDisplay.replied },
  ]

  const smsFunnel = [
    { name: "Sent", value: data?.sms?.sent || 0 },
    { name: "Replied", value: data?.sms?.replied || 0 },
    { name: "Interested", value: data?.sms?.interested || 0 },
    { name: "Appointments", value: data?.sms?.appointments || 0 },
  ].filter((d) => d.value > 0 || d.name === "Sent")

  const totalAppointments =
    dashboardMetrics?.totalAppointments ??
    (data?.calls?.appointments || 0) +
      (data?.emails?.appointments || 0) +
      (data?.sms?.appointments || 0)

  const channelCalls = dashboardMetrics?.calls?.appointments ?? data?.calls?.appointments ?? 0
  const channelEmails = dashboardMetrics?.emails?.appointments ?? data?.emails?.appointments ?? 0
  const channelSms = dashboardMetrics?.sms?.appointments ?? data?.sms?.appointments ?? 0
  const appointmentsByChannel = [
    { name: "Calls", value: channelCalls },
    { name: "Emails", value: channelEmails },
    { name: "SMS", value: channelSms },
  ].filter((d) => d.value > 0)
  const appointmentsByChannelForChart =
    appointmentsByChannel.length > 0
      ? appointmentsByChannel
      : (totalAppointments ?? 0) > 0
        ? [{ name: "All channels", value: totalAppointments ?? 0 }]
        : []

  return (
    <>
      <DashboardHeader />
      <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-slate-50/30">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mt-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Analytics & Reporting</h1>
            <p className="text-muted-foreground text-sm mt-1">
              Performance by channel. Use tabs to focus on General, Calls, Emails, or SMS.
            </p>
          </div>
        </div>

        <Tabs defaultValue="general" className="w-full">
          <TabsList className="grid w-full max-w-md grid-cols-4 h-11 rounded-xl bg-slate-100 p-1">
            <TabsTrigger value="general" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
              <BarChart3 className="h-4 w-4" />
              General
            </TabsTrigger>
            <TabsTrigger value="calls" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
              <PhoneCall className="h-4 w-4" />
              Calls
            </TabsTrigger>
            <TabsTrigger value="emails" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
              <MailIcon className="h-4 w-4" />
              Emails
            </TabsTrigger>
            <TabsTrigger value="sms" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
              <MessageCircle className="h-4 w-4" />
              SMS
            </TabsTrigger>
          </TabsList>

          <TabsContent value="general" className="mt-6 space-y-6">
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <div className="flex items-center justify-between space-y-0 pb-2">
                    <p className="text-sm font-medium text-slate-600">Total Appointments</p>
                    <Activity className="h-4 w-4 text-blue-600" />
                  </div>
                  <div className="text-2xl font-bold text-slate-900">{totalAppointments}</div>
                  <p className="text-xs text-slate-500 mt-1">Across all channels</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <div className="flex items-center justify-between space-y-0 pb-2">
                    <p className="text-sm font-medium text-slate-600">Total Call Cost</p>
                    <DollarSign className="h-4 w-4 text-emerald-600" />
                  </div>
                  <div className="text-2xl font-bold text-slate-900">
                    ${((data?.calls?.cost_cents || 0) / 100).toFixed(2)}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">For {Math.round(data?.calls?.duration_mins || 0)} minutes</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <div className="flex items-center justify-between space-y-0 pb-2">
                    <p className="text-sm font-medium text-slate-600">Email Open Rate</p>
                    <Mail className="h-4 w-4 text-indigo-600" />
                  </div>
                  <div className="text-2xl font-bold text-slate-900">
                    {data?.emails?.sent > 0 ? Math.round((data.emails.opened / data.emails.sent) * 100) : 0}%
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{data?.emails?.opened || 0} opens</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <div className="flex items-center justify-between space-y-0 pb-2">
                    <p className="text-sm font-medium text-slate-600">SMS Reply Rate</p>
                    <MessageSquare className="h-4 w-4 text-purple-600" />
                  </div>
                  <div className="text-2xl font-bold text-slate-900">
                    {data?.sms?.sent > 0 ? Math.round((data.sms.replied / data.sms.sent) * 100) : 0}%
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{data?.sms?.replied || 0} replies</p>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              <Card className="lg:col-span-2 border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <TrendingUp className="h-5 w-5 text-blue-500" />
                    Pipeline Summary
                  </CardTitle>
                  <CardDescription>Lead volume by display stage</CardDescription>
                </CardHeader>
                <CardContent className="h-[300px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={pipelineData} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                      <YAxis
                        dataKey="stageShort"
                        type="category"
                        stroke="#64748b"
                        fontSize={11}
                        tickLine={false}
                        axisLine={false}
                        width={160}
                      />
                      <Tooltip
                        cursor={{ fill: "#f8fafc" }}
                        contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }}
                      />
                      <Bar dataKey="count" fill="#3b82f6" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
                {pipelineData.length > 0 && (
                  <CardContent className="border-t border-slate-100 bg-slate-50/50 px-4 py-3">
                    <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-slate-600">
                      {pipelineData.map((item: any) => {
                        const total = pipelineData.reduce((sum: number, p: any) => sum + (p.count || 0), 0)
                        const pctRaw = total > 0 ? ((item.count || 0) / total) * 100 : 0
                        const pct = pctRaw < 1 && pctRaw > 0 ? pctRaw.toFixed(1) : Math.round(pctRaw).toString()
                        return (
                          <span key={item.stage} className="flex items-center gap-1">
                            <span className="font-semibold">{item.stage}</span>
                            <span className="text-slate-400">
                              ({item.count} / {pct}%)
                            </span>
                          </span>
                        )
                      })}
                    </div>
                  </CardContent>
                )}
              </Card>

              <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Target className="h-5 w-5 text-pink-500" />
                    Appointments by Channel
                  </CardTitle>
                  <CardDescription>Where bookings come from</CardDescription>
                </CardHeader>
                <CardContent className="h-[300px]">
                  {appointmentsByChannelForChart.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={appointmentsByChannelForChart}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          outerRadius={80}
                        >
                          {appointmentsByChannelForChart.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={COLORS[(index + 2) % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Legend layout="horizontal" verticalAlign="bottom" align="center" iconType="circle" />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-slate-400 text-sm">
                      No appointments yet
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="calls" className="mt-6 space-y-6">
            <div className="grid gap-4 md:grid-cols-3">
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Total Call Cost</p>
                  <div className="text-2xl font-bold text-slate-900">
                    ${((data?.calls?.cost_cents || 0) / 100).toFixed(2)}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{Math.round(data?.calls?.duration_mins || 0)} minutes</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Calls Sent</p>
                  <div className="text-2xl font-bold text-slate-900">{data?.calls?.sent || 0}</div>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Appointments from Calls</p>
                  <div className="text-2xl font-bold text-slate-900">{data?.calls?.appointments || 0}</div>
                </CardContent>
              </Card>
            </div>
            <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Phone className="h-5 w-5 text-emerald-500" />
                  Call Outcomes
                </CardTitle>
                <CardDescription>Breakdown of {data?.calls?.sent || 0} total calls</CardDescription>
              </CardHeader>
              <CardContent className="h-[320px]">
                {callOutcomes.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={callOutcomes}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={60}
                        outerRadius={80}
                        paddingAngle={5}
                      >
                        {callOutcomes.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                      <Legend layout="horizontal" verticalAlign="bottom" align="center" iconType="circle" />
                    </PieChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-400 text-sm">No call data</div>
                )}
              </CardContent>
            </Card>

            {callsDailyChart.length > 0 && (
              <div className="grid gap-6 md:grid-cols-2">
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Calls sent over time</CardTitle>
                    <CardDescription>Daily call volume</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={callsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="sent" stroke="#10b981" strokeWidth={2} dot={{ r: 3 }} name="Calls sent" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Call cost over time</CardTitle>
                    <CardDescription>Daily cost ($)</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={callsDailyChart.map((d: any) => ({ ...d, cost: (d.cost_cents || 0) / 100 }))}
                      >
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} formatter={(v: number) => [`$${v.toFixed(2)}`, "Cost"]} />
                        <Area type="monotone" dataKey="cost" stroke="#059669" fill="#10b981" fillOpacity={0.3} name="Cost" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            )}
            {callsDailyChart.length > 0 && (
              <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                <CardHeader>
                  <CardTitle className="text-base">Appointments from calls over time</CardTitle>
                  <CardDescription>Daily appointments booked from calls</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={callsDailyChart}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                      <Bar dataKey="appointments" fill="#10b981" radius={[4, 4, 0, 0]} name="Appointments" />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          <TabsContent value="emails" className="mt-6 space-y-6">
            {Array.isArray(data?.instantlyCampaigns) && data.instantlyCampaigns.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-slate-600">Campaign:</span>
                <Select value={emailCampaignFilter || "all"} onValueChange={handleEmailCampaignChange}>
                  <SelectTrigger className="min-w-[280px] w-[280px] shrink-0">
                    <SelectValue placeholder="All campaigns" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All campaigns</SelectItem>
                    {data.instantlyCampaigns.map((c: any) => (
                      <SelectItem key={c.campaign_id} value={c.campaign_id}>
                        {getCampaignName(c.campaign_id) || c.campaign_name || c.campaign_id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Emails Sent</p>
                  <div className="text-2xl font-bold text-slate-900">{emailMetricsForDisplay.sent}</div>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Open Rate</p>
                  <div className="text-2xl font-bold text-slate-900">
                    {emailMetricsForDisplay.sent > 0 ? Math.round((emailMetricsForDisplay.opened / emailMetricsForDisplay.sent) * 100) : 0}%
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{emailMetricsForDisplay.opened} opens</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Appointments from Emails</p>
                  <div className="text-2xl font-bold text-slate-900">{emailMetricsForDisplay.appointments}</div>
                </CardContent>
              </Card>
            </div>
            <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Mail className="h-5 w-5 text-indigo-500" />
                  Email Engagement
                </CardTitle>
                <CardDescription>Sent → Opened → Clicked → Replied</CardDescription>
              </CardHeader>
              <CardContent className="h-[320px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={emailFunnel}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="name" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                    <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                    <Area type="monotone" dataKey="value" stroke="#6366f1" fill="#818cf8" fillOpacity={0.3} />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {emailsDailyChart.length > 0 && (
              <div className="grid gap-6 md:grid-cols-2">
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Emails sent over time</CardTitle>
                    <CardDescription>Daily email volume</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="sent" stroke="#6366f1" strokeWidth={2} dot={false} name="Emails sent" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Opens over time</CardTitle>
                    <CardDescription>Daily email opens</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="opened" stroke="#818cf8" strokeWidth={2} dot={false} name="Opened" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            )}
            {emailsDailyChart.length > 0 && (
              <div className="grid gap-6 md:grid-cols-2">
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Replies over time</CardTitle>
                    <CardDescription>Daily email replies</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="replied" stroke="#6366f1" strokeWidth={2} dot={false} name="Replies" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Appointments from emails over time</CardTitle>
                    <CardDescription>Daily appointments from email</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="appointments" stroke="#8b5cf6" strokeWidth={2} dot={false} name="Appointments" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>

          <TabsContent value="sms" className="mt-6 space-y-6">
            <div className="grid gap-4 md:grid-cols-3">
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">SMS Sent</p>
                  <div className="text-2xl font-bold text-slate-900">{data?.sms?.sent || 0}</div>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Reply Rate</p>
                  <div className="text-2xl font-bold text-slate-900">
                    {data?.sms?.sent > 0 ? Math.round((data.sms.replied / data.sms.sent) * 100) : 0}%
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{data?.sms?.replied || 0} replies</p>
                </CardContent>
              </Card>
              <Card className="border-slate-200 shadow-sm">
                <CardContent className="p-6">
                  <p className="text-sm font-medium text-slate-600">Appointments from SMS</p>
                  <div className="text-2xl font-bold text-slate-900">{data?.sms?.appointments || 0}</div>
                </CardContent>
              </Card>
            </div>
            <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MessageSquare className="h-5 w-5 text-purple-500" />
                  SMS Engagement
                </CardTitle>
                <CardDescription>Sent → Replied → Interested → Appointments</CardDescription>
              </CardHeader>
              <CardContent className="h-[320px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={smsFunnel}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="name" stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis stroke="#64748b" fontSize={12} tickLine={false} axisLine={false} />
                    <Tooltip
                      cursor={{ fill: "#f8fafc" }}
                      contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }}
                    />
                    <Bar dataKey="value" fill="#a855f7" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            {smsDailyChart.length > 0 && (
              <div className="grid gap-6 md:grid-cols-2">
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">SMS sent over time</CardTitle>
                    <CardDescription>Daily SMS volume</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={smsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="sent" stroke="#a855f7" strokeWidth={2} dot={{ r: 3 }} name="SMS sent" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
                <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                  <CardHeader>
                    <CardTitle className="text-base">Replies & reply rate over time</CardTitle>
                    <CardDescription>Daily replies and reply rate %</CardDescription>
                  </CardHeader>
                  <CardContent className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={smsDailyChart}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis yAxisId="left" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis yAxisId="right" orientation="right" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} formatter={(v: number, name: string) => [name === "replyRate" ? `${v}%` : v, name === "replyRate" ? "Reply rate" : "Replies"]} />
                        <Line yAxisId="left" type="monotone" dataKey="replied" stroke="#c084fc" strokeWidth={2} dot={{ r: 3 }} name="Replies" />
                        <Line yAxisId="right" type="monotone" dataKey="replyRate" stroke="#ec4899" strokeWidth={2} dot={{ r: 3 }} name="replyRate" />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            )}
            {smsDailyChart.length > 0 && (
              <Card className="border-slate-200 shadow-sm overflow-hidden rounded-2xl">
                <CardHeader>
                  <CardTitle className="text-base">Appointments from SMS over time</CardTitle>
                  <CardDescription>Daily appointments from SMS</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={smsDailyChart}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                      <Bar dataKey="appointments" fill="#a855f7" radius={[4, 4, 0, 0]} name="Appointments" />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </>
  )
}

export default function AnalyticsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="p-4 space-y-4 animate-pulse">
          <div className="h-8 w-48 bg-muted rounded" />
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <Card className="h-[350px] bg-muted/50" />
            <Card className="h-[350px] bg-muted/50" />
            <Card className="h-[350px] bg-muted/50" />
          </div>
        </div>
      }
    >
      <AnalyticsContent />
    </React.Suspense>
  )
}
