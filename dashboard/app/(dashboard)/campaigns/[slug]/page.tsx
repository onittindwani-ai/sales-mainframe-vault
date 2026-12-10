"use client"

import * as React from "react"
import Link from "next/link"
import { useParams, useSearchParams } from "next/navigation"
import {
  Phone,
  Mail,
  MessageSquare,
  Users,
  Loader2,
  ChevronLeft,
  ChevronDown,
  PhoneCall,
  MailIcon,
  MessageCircle,
  DollarSign,
  Clock,
  Calendar,
} from "lucide-react"
import {
  getLeadsByLeadlists,
  getLeadsCountByLeadlists,
  getCallAnalyticsByLeadlists,
  getEmailAnalyticsByLeadlists,
  getSmsAnalyticsByLeadlists,
  getCallAnalyticsDailyByLeadlists,
  getEmailAnalyticsDailyByLeadlists,
  getSmsAnalyticsDailyByLeadlists,
} from "@/app/actions/campaigns"
import {
  CAMPAIGN_LEADLIST_MAP,
  type CampaignLead,
  type CallAnalyticsByLeadlist,
  type EmailAnalyticsByLeadlist,
  type SmsAnalyticsByLeadlist,
  type CallDailyRow,
  type EmailDailyRow,
  type SmsDailyRow,
} from "@/lib/campaigns-config"
import {
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts"
import { DashboardHeader } from "@/components/dashboard-header"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { getDisplayStatusLabel, getStatusColorClass, PIPELINE_STATUSES, STATUS_LABELS } from "@/app/lib/pipeline-statuses"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

const PAGE_SIZE = 20

const CAMPAIGN_NAMES: Record<string, string> = {
  "segment-a": "{CUSTOMER_TYPE} Segment A",
  "segment-b": "{CUSTOMER_TYPE} Segment B",
  "mql": "MQL",
  "segment-c": "{CUSTOMER_TYPE} Segment C",
  "base": "Base",
}

function CampaignDetailContent() {
  const params = useParams()
  const searchParams = useSearchParams()
  const slug = typeof params.slug === "string" ? params.slug : ""
  const fromParam = searchParams.get("from") || undefined
  const toParam = searchParams.get("to") || undefined

  const leadlists = slug ? (CAMPAIGN_LEADLIST_MAP[slug] ?? []) : []
  const campaignName = CAMPAIGN_NAMES[slug] ?? slug.replace(/-/g, " ")

  const [activeTab, setActiveTab] = React.useState("leads")
  const [leads, setLeads] = React.useState<CampaignLead[]>([])
  const [leadsTotal, setLeadsTotal] = React.useState(0)
  const [leadsPage, setLeadsPage] = React.useState(1)
  const [statusFilter, setStatusFilter] = React.useState<string>("all")
  const [loadingLeads, setLoadingLeads] = React.useState(false)
  const [callAnalytics, setCallAnalytics] = React.useState<CallAnalyticsByLeadlist | null>(null)
  const [emailAnalytics, setEmailAnalytics] = React.useState<EmailAnalyticsByLeadlist | null>(null)
  const [smsAnalytics, setSmsAnalytics] = React.useState<SmsAnalyticsByLeadlist | null>(null)
  const [loadingCalls, setLoadingCalls] = React.useState(false)
  const [loadingEmail, setLoadingEmail] = React.useState(false)
  const [loadingSms, setLoadingSms] = React.useState(false)
  const [callDaily, setCallDaily] = React.useState<CallDailyRow[]>([])
  const [emailDaily, setEmailDaily] = React.useState<EmailDailyRow[]>([])
  const [smsDaily, setSmsDaily] = React.useState<SmsDailyRow[]>([])

  const statusForRpc = statusFilter && statusFilter !== "all" ? statusFilter : null

  function formatChartDate(d: string) {
    if (!d) return ""
    const date = new Date(d + "T00:00:00")
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
  }

  React.useEffect(() => {
    setLeadsPage(1)
  }, [statusFilter])

  React.useEffect(() => {
    if (!leadlists.length) return
    let cancelled = false
    setLoadingLeads(true)
    const offset = (leadsPage - 1) * PAGE_SIZE
    Promise.all([
      getLeadsByLeadlists(leadlists, PAGE_SIZE, offset, fromParam, toParam, statusForRpc),
      getLeadsCountByLeadlists(leadlists, fromParam, toParam, statusForRpc),
    ])
      .then(([list, total]) => {
        if (!cancelled) {
          setLeads(list)
          setLeadsTotal(total)
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLeads(false)
      })
    return () => {
      cancelled = true
    }
  }, [leadlists.join(","), leadsPage, fromParam, toParam, statusForRpc])

  React.useEffect(() => {
    if (!leadlists.length) return
    let cancelled = false
    setLoadingCalls(true)
    getCallAnalyticsByLeadlists(leadlists, fromParam, toParam)
      .then((data) => {
        if (!cancelled) setCallAnalytics(data)
      })
      .finally(() => {
        if (!cancelled) setLoadingCalls(false)
      })
    return () => {
      cancelled = true
    }
  }, [leadlists.join(","), fromParam, toParam])

  React.useEffect(() => {
    if (!leadlists.length) return
    let cancelled = false
    setLoadingEmail(true)
    getEmailAnalyticsByLeadlists(leadlists, fromParam, toParam)
      .then((data) => {
        if (!cancelled) setEmailAnalytics(data)
      })
      .finally(() => {
        if (!cancelled) setLoadingEmail(false)
      })
    return () => {
      cancelled = true
    }
  }, [leadlists.join(","), fromParam, toParam])

  React.useEffect(() => {
    if (!leadlists.length) return
    getCallAnalyticsDailyByLeadlists(leadlists, fromParam, toParam).then(setCallDaily)
  }, [leadlists.join(","), fromParam, toParam])

  React.useEffect(() => {
    if (!leadlists.length) return
    getEmailAnalyticsDailyByLeadlists(leadlists, fromParam, toParam).then(setEmailDaily)
  }, [leadlists.join(","), fromParam, toParam])

  React.useEffect(() => {
    if (!leadlists.length) return
    getSmsAnalyticsDailyByLeadlists(leadlists, fromParam, toParam).then(setSmsDaily)
  }, [leadlists.join(","), fromParam, toParam])

  React.useEffect(() => {
    if (!leadlists.length) return
    let cancelled = false
    setLoadingSms(true)
    getSmsAnalyticsByLeadlists(leadlists, fromParam, toParam)
      .then((data) => {
        if (!cancelled) setSmsAnalytics(data)
      })
      .finally(() => {
        if (!cancelled) setLoadingSms(false)
      })
    return () => {
      cancelled = true
    }
  }, [leadlists.join(","), fromParam, toParam])

  const totalPages = Math.max(1, Math.ceil(leadsTotal / PAGE_SIZE))

  if (!slug || !leadlists.length) {
    return (
      <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-background">
        <DashboardHeader />
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
          <p className="font-medium">Campaign not found.</p>
          <Button variant="link" className="p-0 h-auto mt-2" asChild>
            <Link href="/campaigns">Back to Campaigns</Link>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-background">
      <DashboardHeader />
      <div className="flex flex-col gap-2">
        <Button variant="ghost" size="sm" className="w-fit -ml-2" asChild>
          <Link href={fromParam && toParam ? `/campaigns?from=${encodeURIComponent(fromParam)}&to=${encodeURIComponent(toParam)}` : "/campaigns"}>
            <ChevronLeft className="h-4 w-4 mr-1" />
            Campaigns
          </Link>
        </Button>
        <h1 className="text-2xl font-bold tracking-tight">{campaignName}</h1>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid w-full max-w-lg grid-cols-4 h-11 rounded-xl bg-slate-100 p-1">
          <TabsTrigger value="leads" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
            <Users className="h-4 w-4" />
            All leads
          </TabsTrigger>
          <TabsTrigger value="calls" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
            <PhoneCall className="h-4 w-4" />
            Call analytics
          </TabsTrigger>
          <TabsTrigger value="email" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
            <MailIcon className="h-4 w-4" />
            Email analytics
          </TabsTrigger>
          <TabsTrigger value="sms" className="rounded-lg data-[state=active]:bg-white data-[state=active]:shadow-sm gap-2">
            <MessageCircle className="h-4 w-4" />
            SMS analytics
          </TabsTrigger>
        </TabsList>

        <TabsContent value="leads" className="mt-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="min-w-[260px] w-[260px] shrink-0 justify-between rounded-xl border-input h-10 font-normal"
                >
                  <span className="truncate">
                    {statusFilter === "all" ? "All statuses" : (STATUS_LABELS[statusFilter] ?? statusFilter)}
                  </span>
                  <ChevronDown className="h-4 w-4 opacity-50 shrink-0" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="z-[100] min-w-[260px] rounded-xl shadow-lg border-slate-200/80" align="start" sideOffset={6}>
                <DropdownMenuRadioGroup value={statusFilter} onValueChange={setStatusFilter}>
                  <DropdownMenuRadioItem value="all" className="rounded-lg cursor-pointer">
                    All statuses
                  </DropdownMenuRadioItem>
                  {PIPELINE_STATUSES.map((s) => (
                    <DropdownMenuRadioItem key={s} value={s} className="rounded-lg cursor-pointer">
                      {STATUS_LABELS[s] ?? s}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <Card className="rounded-2xl border-slate-100">
            <CardHeader>
              <CardTitle className="text-lg">Leads in this list</CardTitle>
            </CardHeader>
            <CardContent>
              {loadingLeads ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Company</TableHead>
                        <TableHead>Email</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {leads.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="text-center text-muted-foreground py-8">
                            No leads in this list for the selected filters.
                          </TableCell>
                        </TableRow>
                      ) : (
                        leads.map((lead) => (
                          <TableRow key={lead.id}>
                            <TableCell className="font-medium">{lead.contact_name ?? "—"}</TableCell>
                            <TableCell>{lead.company_name ?? "—"}</TableCell>
                            <TableCell>{lead.email ?? "—"}</TableCell>
                            <TableCell>{lead.phone ?? "—"}</TableCell>
                            <TableCell>
                              <Badge variant="secondary" className={cn("rounded-md text-xs", getStatusColorClass(lead.status))}>
                                {getDisplayStatusLabel(lead.status)}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between mt-4">
                      <p className="text-sm text-muted-foreground">
                        Page {leadsPage} of {totalPages} • {leadsTotal} total
                      </p>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={leadsPage <= 1}
                          onClick={() => setLeadsPage((p) => Math.max(1, p - 1))}
                        >
                          Previous
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={leadsPage >= totalPages}
                          onClick={() => setLeadsPage((p) => p + 1)}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="calls" className="mt-6 space-y-6">
          {loadingCalls ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Phone className="h-4 w-4" />
                    Total calls
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(callAnalytics?.total_calls ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Clock className="h-4 w-4" />
                    Total duration
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">
                    {Math.floor((callAnalytics?.total_duration_seconds ?? 0) / 60)}m {(callAnalytics?.total_duration_seconds ?? 0) % 60}s
                  </p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <DollarSign className="h-4 w-4" />
                    Total cost
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">${((callAnalytics?.total_cost_cents ?? 0) / 100).toFixed(2)}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Calendar className="h-4 w-4" />
                    Appointments booked
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(callAnalytics?.appointments_booked ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
            </div>
            <div className="grid gap-6 md:grid-cols-2">
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">Calls over time</CardTitle>
                  <CardDescription>Daily call volume</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {callDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={callDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="calls_count" stroke="#10b981" strokeWidth={2} dot={false} name="Calls" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No call data for this period</div>
                  )}
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">Call cost over time</CardTitle>
                  <CardDescription>Daily cost ($)</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {callDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={callDaily.map((r) => ({ ...r, label: formatChartDate(r.d), cost: r.cost_cents / 100 }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} formatter={(v: number) => [`$${Number(v).toFixed(2)}`, "Cost"]} />
                        <Area type="monotone" dataKey="cost" stroke="#059669" fill="#10b981" fillOpacity={0.3} name="Cost" />
                      </AreaChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No cost data for this period</div>
                  )}
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100 overflow-hidden md:col-span-2">
                <CardHeader>
                  <CardTitle className="text-base">Appointments from calls over time</CardTitle>
                  <CardDescription>Daily appointments booked</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {callDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={callDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Bar dataKey="appointments" fill="#10b981" radius={[4, 4, 0, 0]} name="Appointments" />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No appointment data for this period</div>
                  )}
                </CardContent>
              </Card>
            </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="email" className="mt-6 space-y-6">
          {loadingEmail ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">Leads in list</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(emailAnalytics?.leads_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <Mail className="h-4 w-4" />
                    Email sent
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(emailAnalytics?.email_sent_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">Email opened</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(emailAnalytics?.email_opened_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">Email replied</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(emailAnalytics?.email_replied_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
            </div>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">Emails sent over time</CardTitle>
                  <CardDescription>Daily volume</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {emailDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="sent" stroke="#6366f1" strokeWidth={2} dot={false} name="Sent" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No email data for this period</div>
                  )}
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">Opens over time</CardTitle>
                  <CardDescription>Daily email opens</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {emailDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="opened" stroke="#818cf8" strokeWidth={2} dot={false} name="Opened" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No open data for this period</div>
                  )}
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">Replies over time</CardTitle>
                  <CardDescription>Daily email replies</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {emailDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={emailDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="replied" stroke="#6366f1" strokeWidth={2} dot={false} name="Replied" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No reply data for this period</div>
                  )}
                </CardContent>
              </Card>
            </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="sms" className="mt-6 space-y-6">
          {loadingSms ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">Leads in list</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(smsAnalytics?.leads_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                    <MessageSquare className="h-4 w-4" />
                    Messaged
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(smsAnalytics?.messaged_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium text-muted-foreground">Replied</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-2xl font-bold">{(smsAnalytics?.replied_count ?? 0).toLocaleString()}</p>
                </CardContent>
              </Card>
            </div>
            <div className="grid gap-6 md:grid-cols-2">
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">SMS messaged over time</CardTitle>
                  <CardDescription>Daily volume</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {smsDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={smsDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="messaged" stroke="#8b5cf6" strokeWidth={2} dot={false} name="Messaged" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No SMS data for this period</div>
                  )}
                </CardContent>
              </Card>
              <Card className="rounded-2xl border-slate-100 overflow-hidden">
                <CardHeader>
                  <CardTitle className="text-base">SMS replies over time</CardTitle>
                  <CardDescription>Daily replies</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {smsDaily.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={smsDaily.map((r) => ({ ...r, label: formatChartDate(r.d) }))}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid #e2e8f0" }} />
                        <Line type="monotone" dataKey="replied" stroke="#a78bfa" strokeWidth={2} dot={false} name="Replied" />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No reply data for this period</div>
                  )}
                </CardContent>
              </Card>
            </div>
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}

export default function CampaignDetailPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex flex-1 flex-col gap-6 p-6 pt-0 bg-background">
          <div className="h-14 shrink-0 rounded-t-xl bg-muted/30 animate-pulse" />
          <div className="h-10 w-48 animate-pulse rounded bg-muted/50" />
          <div className="h-64 animate-pulse rounded-2xl bg-muted/30" />
        </div>
      }
    >
      <CampaignDetailContent />
    </React.Suspense>
  )
}
