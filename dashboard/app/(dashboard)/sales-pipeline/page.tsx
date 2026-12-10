"use client"

import * as React from "react"
import { 
  Search,
  MoreVertical,
  ChevronDown,
  Mail,
  Phone,
  MessageSquare,
  Clock,
  Calendar,
  Building,
  MapPin,
  DollarSign,
  ExternalLink,
} from "lucide-react"
import {
  getLeads,
  Lead,
  getLeadDetails,
  getPipelineStats,
  PipelineStats,
  getLeadsCount,
} from "@/app/actions/sales-pipeline"
import { getLeadHubSpotData } from "@/app/actions/lead"
import type { LeadHubSpotData } from "@/app/actions/lead"
import { useSearchParams } from "next/navigation"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { 
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DashboardHeader } from "@/components/dashboard-header"
import { getStatusLabel, getStatusColorClass, getDisplayStatusLabel, PIPELINE_STATUSES } from "@/app/lib/pipeline-statuses"

export default function SalesPipelinePage() {
  const PAGE_SIZE = 20
  const [leads, setLeads] = React.useState<Lead[]>([])
  const [initialLoading, setInitialLoading] = React.useState(true)
  const [listLoading, setListLoading] = React.useState(false)
  const isFirstLoad = React.useRef(true)
  const [searchQuery, setSearchQuery] = React.useState("")
  const searchParams = useSearchParams()
  const leadIdParam = searchParams.get("leadId")
  const [pipelineStats, setPipelineStats] = React.useState<PipelineStats | null>(null)
  const [statusFilter, setStatusFilter] = React.useState<string>("all")
  const [page, setPage] = React.useState(1)
  const [totalLeads, setTotalLeads] = React.useState(0)

  // Side Panel State
  const [selectedLeadId, setSelectedLeadId] = React.useState<string | null>(null)
  const [leadDetails, setLeadDetails] = React.useState<any>(null)
  const [detailsLoading, setDetailsLoading] = React.useState(false)
  const [hubspotData, setHubspotData] = React.useState<LeadHubSpotData | null>(null)
  const [hubspotLoading, setHubspotLoading] = React.useState(false)

  // Sync URL parameter to selected lead
  React.useEffect(() => {
    if (leadIdParam) {
      setSelectedLeadId(leadIdParam)
    }
  }, [leadIdParam])

  const [debouncedSearch, setDebouncedSearch] = React.useState("")
  React.useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchQuery)
      setPage(1)
    }, 400)
    return () => clearTimeout(t)
  }, [searchQuery])

  const isFiltering = debouncedSearch.trim() !== "" || statusFilter !== "all"

  // Single effect: initial load uses full-page spinner; subsequent changes use inline skeleton
  React.useEffect(() => {
    let cancelled = false
    if (isFirstLoad.current) {
      setInitialLoading(true)
    } else {
      setListLoading(true)
    }
    const offset = isFiltering ? 0 : (page - 1) * PAGE_SIZE
    const fetchLimit = isFiltering ? 500 : PAGE_SIZE

    Promise.all([
      getLeads(fetchLimit, offset, undefined, undefined, statusFilter, null, debouncedSearch),
      getPipelineStats(undefined, undefined),
      getLeadsCount(undefined, undefined, statusFilter, debouncedSearch),
    ])
      .then(([data, stats, total]) => {
        if (cancelled) return
        setLeads(data || [])
        setPipelineStats(stats ?? null)
        setTotalLeads(total)
      })
      .catch((error) => {
        if (!cancelled) console.error("Error fetching pipeline data:", error)
      })
      .finally(() => {
        if (!cancelled) {
          setInitialLoading(false)
          setListLoading(false)
          isFirstLoad.current = false
        }
      })

    return () => { cancelled = true }
  }, [statusFilter, page, debouncedSearch])

  // Fetch HubSpot data when a lead with hubspot_contact_vid is selected
  React.useEffect(() => {
    const lead = leads.find((l) => l.id === selectedLeadId)
    if (!selectedLeadId || !(lead as any)?.hubspot_contact_vid) {
      setHubspotData(null)
      return
    }
    setHubspotLoading(true)
    getLeadHubSpotData(selectedLeadId)
      .then((d) => setHubspotData(d))
      .catch(() => setHubspotData(null))
      .finally(() => setHubspotLoading(false))
  }, [selectedLeadId, leads])

  // Fetch detailed info when a lead is selected
  React.useEffect(() => {
    if (!selectedLeadId) {
      setLeadDetails(null)
      return
    }

    async function fetchDetails() {
      setDetailsLoading(true)
      try {
        const details = await getLeadDetails(selectedLeadId!)
        setLeadDetails(details)
      } catch (error) {
        console.error("Error fetching lead details:", error)
      } finally {
        setDetailsLoading(false)
      }
    }

    fetchDetails()
  }, [selectedLeadId])

  const filteredLeads = leads || []

  if (initialLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 bg-slate-50/50">
        <div className="text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
          <h3 className="mt-4 text-lg font-medium text-slate-600">Loading pipeline...</h3>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-[calc(100vh-theme(spacing.12))] md:h-[calc(100vh-theme(spacing.14))] flex-col gap-0 bg-slate-50/30">
      <DashboardHeader />
      {/* Header summary + Filters Bar */}
      <div className="bg-white border-b border-slate-100 z-10 shrink-0">
        {/* Pipeline summary stats */}
        <div className="px-5 pt-5 pb-3">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Sales Pipeline</h1>
              <p className="text-[13px] text-slate-500 mt-1">
                {totalLeads > 0
                  ? `Tracking ${totalLeads.toLocaleString()} leads across your funnel.`
                  : "Tracking leads and activity across your funnel."}
              </p>
            </div>
            {/* No extra tiles here – keep header minimal for Sales Pipeline */}
          </div>
        </div>

        {/* Filters Bar */}
        <div className="flex flex-col md:flex-row items-center gap-4 px-5 pb-5 pt-2">
          <div className="relative flex-1 w-full max-w-2xl">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-[18px] w-[18px] text-slate-400" />
            <Input 
              placeholder="Search leads..." 
              className="pl-10 h-11 w-full rounded-xl border-slate-200 bg-white hover:bg-slate-50 transition-colors text-[15px] shadow-sm focus-visible:ring-1 focus-visible:ring-slate-300"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-3 w-full md:w-auto shrink-0">
            {/* Status filter */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="rounded-xl h-11 px-4 border-slate-200 text-slate-700 font-medium shadow-sm bg-white hover:bg-slate-50 flex-1 md:flex-none justify-between gap-3"
                >
                  <span>
                    {statusFilter === "all"
                      ? "All Statuses"
                      : getStatusLabel(statusFilter)}
                  </span>
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px]">
                <DropdownMenuRadioGroup
                  value={statusFilter}
                  onValueChange={(value) => {
                    setStatusFilter(value)
                    setPage(1)
                  }}
                >
                  <DropdownMenuRadioItem value="all">All Statuses</DropdownMenuRadioItem>
                  {PIPELINE_STATUSES.map((status) => (
                    <DropdownMenuRadioItem key={status} value={status}>
                      {getStatusLabel(status)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-6">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <Table>
            <TableHeader className="bg-white">
              <TableRow className="border-b border-slate-100 hover:bg-transparent">
                <TableHead className="w-[50px] pl-6 py-4">
                  <div className="h-[18px] w-[18px] rounded-[5px] border-2 border-slate-200 bg-white" />
                </TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[20%]">Name</TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[25%]">Email</TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[15%]">Phone</TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[20%]">Company</TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[15%]">Title</TableHead>
                <TableHead className="font-bold text-[13px] text-slate-900 w-[120px]">Status</TableHead>
                <TableHead className="w-[50px] pr-4"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listLoading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <TableRow key={i} className="border-b border-slate-50">
                    <TableCell className="pl-6 py-4">
                      <div className="h-[18px] w-[18px] rounded-[5px] bg-slate-100 animate-pulse" />
                    </TableCell>
                    <TableCell><div className="h-4 w-32 bg-slate-100 rounded animate-pulse" /></TableCell>
                    <TableCell><div className="h-4 w-44 bg-slate-100 rounded animate-pulse" /></TableCell>
                    <TableCell><div className="h-4 w-28 bg-slate-100 rounded animate-pulse" /></TableCell>
                    <TableCell><div className="h-4 w-32 bg-slate-100 rounded animate-pulse" /></TableCell>
                    <TableCell><div className="h-4 w-24 bg-slate-100 rounded animate-pulse" /></TableCell>
                    <TableCell><div className="h-6 w-20 bg-slate-100 rounded-full animate-pulse" /></TableCell>
                    <TableCell className="pr-4" />
                  </TableRow>
                ))
              ) : filteredLeads.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-32 text-center text-slate-500 font-medium">
                    {searchQuery.trim()
                      ? "No leads found matching your search."
                      : "No leads in this status."}
                  </TableCell>
                </TableRow>
              ) : (
                filteredLeads.map((lead) => (
                  <TableRow 
                    key={lead.id} 
                    className="hover:bg-slate-50/80 transition-colors group border-b border-slate-50 last:border-0 cursor-pointer"
                    onClick={() => setSelectedLeadId(lead.id)}
                  >
                    <TableCell className="pl-6 py-4">
                      <div className="h-[18px] w-[18px] rounded-[5px] border-2 border-slate-200 group-hover:border-slate-300 bg-white transition-colors" />
                    </TableCell>
                    <TableCell className="font-semibold text-[14px] text-slate-900">
                      {lead.company_name || lead.contact_name || "Unknown"}
                    </TableCell>
                    <TableCell className="text-[14px] text-slate-600 font-medium">
                      {lead.email || "—"}
                    </TableCell>
                    <TableCell className="text-[14px] text-slate-600 font-medium">
                      {lead.phone || "—"}
                    </TableCell>
                    <TableCell className="text-[14px] text-slate-600 font-medium">
                      {lead.company_name || "—"}
                    </TableCell>
                    <TableCell className="text-[14px] text-slate-600 font-medium">
                      {lead.job_title || "—"}
                    </TableCell>
                    <TableCell>
                      <Badge 
                        variant="secondary" 
                        className={cn("px-3 py-1 text-[12px] font-bold rounded-full border-0 shadow-sm", getStatusColorClass(lead.status))}
                      >
                        {getDisplayStatusLabel(lead.status)}
                      </Badge>
                    </TableCell>
                    <TableCell className="pr-4">
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity">
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {/* Pagination — hidden when search or status filter is active */}
          {totalLeads > 0 && (
            <div className="flex items-center justify-between px-6 py-4 border-t border-slate-100 bg-slate-50/50">
              <p className="text-[13px] font-medium text-slate-600">
                {isFiltering
                  ? `Showing ${filteredLeads.length} result${filteredLeads.length !== 1 ? "s" : ""}`
                  : leads.length === 0
                  ? `Showing 0 of ${totalLeads.toLocaleString()}`
                  : `Showing ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, totalLeads)} of ${totalLeads.toLocaleString()}`}
              </p>
              {!isFiltering && (
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-lg border-slate-200"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <span className="text-[13px] font-medium text-slate-600 px-2">
                    Page {page} of {Math.ceil(totalLeads / PAGE_SIZE)}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-lg border-slate-200"
                    disabled={page >= Math.ceil(totalLeads / PAGE_SIZE)}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Side Panel for Lead Details */}
      <Sheet open={!!selectedLeadId} onOpenChange={(open) => !open && setSelectedLeadId(null)}>
        <SheetContent className="w-full sm:max-w-xl md:max-w-2xl overflow-y-auto p-0 bg-slate-50/50">
          {detailsLoading ? (
            <div className="flex items-center justify-center h-full">
              <div className="sr-only">
                {/* Needed for Radix accessibility when content is loading */}
                <SheetHeader>
                  <SheetTitle>Lead details</SheetTitle>
                </SheetHeader>
              </div>
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-slate-900" />
            </div>
          ) : !leadDetails || !leadDetails.lead ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center px-6">
                <SheetHeader className="sr-only">
                  <SheetTitle>Lead details not found</SheetTitle>
                </SheetHeader>
                <h3 className="text-sm font-semibold text-slate-900 mb-1">No details found for this lead</h3>
                <p className="text-xs text-slate-500">
                  This lead may have been deleted or is missing in the analytics functions.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-col min-h-full bg-white">
              {/* Header */}
              <div className="p-6 border-b border-slate-100 bg-white sticky top-0 z-10">
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center gap-4">
                    <div className="h-14 w-14 rounded-full bg-slate-900 text-white flex items-center justify-center text-xl font-bold shadow-sm">
                      {(leadDetails.lead?.company_name || leadDetails.lead?.contact_name || "UL")
                        .split(" ")
                        .map((n: string) => n[0])
                        .join("")
                        .substring(0, 2)
                        .toUpperCase()}
                    </div>
                    <div>
                      <SheetTitle className="text-2xl font-bold text-slate-900">
                        {leadDetails.lead?.company_name ||
                          leadDetails.lead?.contact_name ||
                          "Unknown Lead"}
                      </SheetTitle>
                      {leadDetails.lead?.contact_name && leadDetails.lead?.company_name && (
                        <div className="text-sm font-medium text-slate-500 mt-1 flex items-center gap-2">
                          <Building className="h-3.5 w-3.5" />
                          {leadDetails.lead.contact_name}
                        </div>
                      )}
                    </div>
                  </div>
                  <Badge
                    className={cn("border-0 shadow-none uppercase tracking-wider font-bold text-[10px] px-2 py-1", getStatusColorClass(leadDetails.lead?.status))}
                  >
                    {getDisplayStatusLabel(leadDetails.lead?.status)}
                  </Badge>
                </div>
              </div>

              {/* Tabs */}
              <Tabs defaultValue="overview" className="flex-1 flex flex-col">
                <div className="px-6 border-b border-slate-100 bg-white">
                  <TabsList className="h-12 bg-transparent p-0 border-b-0 space-x-6">
                    <TabsTrigger value="overview" className="data-[state=active]:border-b-2 data-[state=active]:border-slate-900 data-[state=active]:shadow-none rounded-none px-0 h-12 font-semibold text-slate-500 data-[state=active]:text-slate-900">
                      Overview
                    </TabsTrigger>
                    <TabsTrigger value="conversations" className="data-[state=active]:border-b-2 data-[state=active]:border-slate-900 data-[state=active]:shadow-none rounded-none px-0 h-12 font-semibold text-slate-500 data-[state=active]:text-slate-900">
                      Conversations ({leadDetails.conversations?.length || 0})
                    </TabsTrigger>
                    <TabsTrigger value="calls" className="data-[state=active]:border-b-2 data-[state=active]:border-slate-900 data-[state=active]:shadow-none rounded-none px-0 h-12 font-semibold text-slate-500 data-[state=active]:text-slate-900">
                      Call Logs ({leadDetails.calls?.length || 0})
                    </TabsTrigger>
                    <TabsTrigger value="followups" className="data-[state=active]:border-b-2 data-[state=active]:border-slate-900 data-[state=active]:shadow-none rounded-none px-0 h-12 font-semibold text-slate-500 data-[state=active]:text-slate-900">
                      Follow-ups
                    </TabsTrigger>
                  </TabsList>
                </div>

                <div className="flex-1 bg-slate-50/50 p-6">
                  <TabsContent value="overview" className="mt-0 space-y-6">
                    {/* Contact Info */}
                    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50">
                        <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Contact Information</h3>
                      </div>
                      <div className="p-5 space-y-4">
                        <div className="grid grid-cols-3 gap-4">
                          <div className="col-span-1 text-[13px] font-medium text-slate-500 flex items-center gap-2">
                            <Mail className="h-3.5 w-3.5" /> Email
                          </div>
                          <div className="col-span-2 text-[14px] font-medium text-slate-900">{leadDetails.lead?.email || "—"}</div>
                        </div>
                        <div className="grid grid-cols-3 gap-4">
                          <div className="col-span-1 text-[13px] font-medium text-slate-500 flex items-center gap-2">
                            <Phone className="h-3.5 w-3.5" /> Phone
                          </div>
                          <div className="col-span-2 text-[14px] font-medium text-slate-900">{leadDetails.lead?.phone || "—"}</div>
                        </div>
                        <div className="grid grid-cols-3 gap-4">
                          <div className="col-span-1 text-[13px] font-medium text-slate-500 flex items-center gap-2">
                            <MapPin className="h-3.5 w-3.5" /> Location
                          </div>
                          <div className="col-span-2 text-[14px] font-medium text-slate-900">
                            {[leadDetails.lead?.city, leadDetails.lead?.state, leadDetails.lead?.country].filter(Boolean).join(', ') || "—"}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Engagement Stats & Spend */}
                    <div className="grid grid-cols-2 gap-4">
                      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">Total Call Spend</div>
                        <div className="flex items-baseline gap-1">
                          <span className="text-3xl font-bold text-slate-900">
                            ${((leadDetails.total_call_spend || 0) / 100).toFixed(2)}
                          </span>
                          <span className="text-xs font-medium text-slate-400">USD</span>
                        </div>
                      </div>
                      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">Engagement Score</div>
                        <div className="text-3xl font-bold text-slate-900">{leadDetails.lead?.engagement_score || 0}</div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4">
                      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">Last Contacted At</div>
                        <div className="flex items-center gap-3">
                          <Clock className="h-4 w-4 text-slate-400" />
                          <div className="text-[15px] font-bold text-slate-900">
                            {leadDetails.lead?.last_called_at ? new Date(leadDetails.lead.last_called_at).toLocaleString() : "Never Contacted"}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Additional Lead Context */}
                    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                      <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50">
                        <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Lead Context & Status</h3>
                      </div>
                      <div className="p-5 space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div className="flex items-center gap-2">
                            <div className={cn("h-2 w-2 rounded-full", leadDetails.lead?.email_opened ? "bg-green-500" : "bg-slate-300")} />
                            <span className="text-[13px] font-medium text-slate-700">Email Opened</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className={cn("h-2 w-2 rounded-full", leadDetails.lead?.email_replied_to ? "bg-green-500" : "bg-slate-300")} />
                            <span className="text-[13px] font-medium text-slate-700">Email Replied</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className={cn("h-2 w-2 rounded-full", leadDetails.lead?.sms_replied_to_or_not ? "bg-green-500" : "bg-slate-300")} />
                            <span className="text-[13px] font-medium text-slate-700">SMS Replied</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className={cn("h-2 w-2 rounded-full", leadDetails.lead?.called_or_not === 'yes' ? "bg-green-500" : "bg-slate-300")} />
                            <span className="text-[13px] font-medium text-slate-700">Call Completed</span>
                          </div>
                        </div>
                        
                        {leadDetails.lead?.company_short_description && (
                          <div className="pt-4 border-t border-slate-100">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1">Company Description</span>
                            <p className="text-[13px] text-slate-700 leading-relaxed">{leadDetails.lead.company_short_description}</p>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* HubSpot CRM */}
                    {leadDetails.lead?.hubspot_contact_vid && (
                      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                        <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
                          <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">HubSpot CRM</h3>
                          {leadDetails.lead?.hubspot_contact_url && (
                            <a href={leadDetails.lead.hubspot_contact_url} target="_blank" rel="noopener noreferrer" className="text-[11px] font-semibold text-orange-600 hover:text-orange-700 flex items-center gap-1">
                              Open in HubSpot <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <div className="p-5">
                          {hubspotLoading ? (
                            <p className="text-sm text-slate-400">Loading HubSpot data…</p>
                          ) : hubspotData ? (
                            <div className="space-y-3">
                              <div className="grid grid-cols-2 gap-3 text-sm">
                                <div><span className="text-slate-500 text-xs font-medium">Owner</span><p className="font-medium mt-0.5">{hubspotData.ownerName}</p></div>
                                <div><span className="text-slate-500 text-xs font-medium">Lifecycle Stage</span><p className="font-medium mt-0.5 capitalize">{hubspotData.contact?.properties?.lifecyclestage?.replace(/_/g, " ") || "—"}</p></div>
                                <div><span className="text-slate-500 text-xs font-medium">Lead Status</span><p className="font-medium mt-0.5">{hubspotData.contact?.properties?.hs_lead_status || "—"}</p></div>
                                <div><span className="text-slate-500 text-xs font-medium">Last Note</span><p className="font-medium mt-0.5">{hubspotData.contact?.properties?.notes_last_updated ? new Date(hubspotData.contact.properties.notes_last_updated).toLocaleDateString() : "—"}</p></div>
                              </div>
                              {hubspotData.meetings.length > 0 && (
                                <div className="pt-3 border-t border-slate-100">
                                  <p className="text-sm font-semibold mb-2">Meetings ({hubspotData.meetings.length})</p>
                                  {hubspotData.meetings.map((m: any) => (
                                    <div key={m.id} className="text-xs text-slate-600 py-1 border-b border-slate-50 last:border-0">
                                      {m.properties?.hs_meeting_title || "Meeting"} — {m.properties?.hs_meeting_start_time ? new Date(m.properties.hs_meeting_start_time).toLocaleDateString() : ""}
                                    </div>
                                  ))}
                                </div>
                              )}
                              {hubspotData.notes.length > 0 && (
                                <div className="pt-3 border-t border-slate-100">
                                  <p className="text-sm font-semibold mb-2">Notes ({hubspotData.notes.length})</p>
                                  {hubspotData.notes.map((n: any) => (
                                    <div key={n.id} className="text-xs text-slate-600 py-1 border-b border-slate-50 last:border-0">
                                      {n.properties?.hs_note_body?.slice(0, 120) || ""}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <p className="text-sm text-slate-400">Could not load HubSpot details.</p>
                          )}
                        </div>
                      </div>
                    )}
                  </TabsContent>

                  <TabsContent value="conversations" className="mt-0 space-y-4">
                    {leadDetails.conversations?.length === 0 ? (
                      <div className="text-center py-12 text-slate-500 text-sm">No conversations recorded.</div>
                    ) : (
                      leadDetails.conversations?.map((conv: any) => (
                        <div key={conv.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                          <div className="flex items-center justify-between mb-3">
                            <Badge variant="outline" className="bg-slate-50 text-slate-700 capitalize font-semibold text-[11px]">
                              {conv.conversation_type}
                            </Badge>
                            <span className="text-[12px] font-medium text-slate-400 flex items-center gap-1.5">
                              <Clock className="h-3 w-3" />
                              {new Date(conv.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="text-[14px] text-slate-700 leading-relaxed">
                            {conv.call_summary || conv.email_content || "No content."}
                          </p>
                        </div>
                      ))
                    )}
                  </TabsContent>

                  <TabsContent value="calls" className="mt-0 space-y-4">
                    {leadDetails.calls?.length === 0 ? (
                      <div className="text-center py-12 text-slate-500 text-sm">No call logs found.</div>
                    ) : (
                      leadDetails.calls?.map((call: any) => (
                        <div key={call.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                          <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-2">
                              <Badge className={cn(
                                "border-0 shadow-none font-bold text-[10px] uppercase tracking-wider",
                                call.call_status === 'completed' ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-700"
                              )}>
                                {call.call_status || "Unknown"}
                              </Badge>
                              <span className="text-[12px] font-medium text-slate-500">
                                {call.total_duration_seconds}s duration
                              </span>
                            </div>
                            <span className="text-[12px] font-medium text-slate-400 flex items-center gap-1.5">
                              <Calendar className="h-3 w-3" />
                              {new Date(call.created_at).toLocaleString()}
                            </span>
                          </div>
                          <div className="text-[13px] text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-100">
                            <span className="font-semibold text-slate-900 block mb-1">Summary</span>
                            {call.call_summary || "No summary available."}
                          </div>
                        </div>
                      ))
                    )}
                  </TabsContent>

                  <TabsContent value="followups" className="mt-0 space-y-4">
                    {leadDetails.followups?.length === 0 && leadDetails.sms_queue?.length === 0 ? (
                      <div className="text-center py-12 text-slate-500 text-sm">No scheduled follow-ups.</div>
                    ) : (
                      <div className="space-y-6">
                        {leadDetails.followups?.length > 0 && (
                          <div>
                            <h4 className="text-[12px] font-bold uppercase tracking-wider text-slate-500 mb-3">Follow-up Steps</h4>
                            <div className="space-y-3">
                              {leadDetails.followups.map((f: any) => (
                                <div key={f.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex items-center justify-between">
                                  <div className="flex items-center gap-3">
                                    <div className="h-8 w-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                                      {f.channel === 'email' ? <Mail className="h-4 w-4" /> : <Phone className="h-4 w-4" />}
                                    </div>
                                    <div>
                                      <div className="text-[13px] font-bold text-slate-900 capitalize">{f.channel} Follow-up</div>
                                      <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                                        Scheduled: {new Date(f.scheduled_at_utc).toLocaleString()}
                                      </div>
                                    </div>
                                  </div>
                                  <Badge variant="outline" className="font-semibold text-[10px] uppercase">
                                    {f.status}
                                  </Badge>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        
                        {leadDetails.sms_queue?.length > 0 && (
                          <div>
                            <h4 className="text-[12px] font-bold uppercase tracking-wider text-slate-500 mb-3">SMS Queue</h4>
                            <div className="space-y-3">
                              {leadDetails.sms_queue.map((sq: any) => (
                                <div key={sq.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex items-center justify-between">
                                  <div className="flex items-center gap-3">
                                    <div className="h-8 w-8 rounded-lg bg-purple-50 text-purple-600 flex items-center justify-center">
                                      <MessageSquare className="h-4 w-4" />
                                    </div>
                                    <div>
                                      <div className="text-[13px] font-bold text-slate-900">SMS Message</div>
                                      <div className="text-[11px] font-medium text-slate-500 mt-0.5 max-w-[250px] truncate">
                                        {sq.sms_data || "No content"}
                                      </div>
                                    </div>
                                  </div>
                                  <Badge variant="outline" className="font-semibold text-[10px] uppercase">
                                    {sq.status}
                                  </Badge>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </TabsContent>
                </div>
              </Tabs>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}