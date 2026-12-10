"use client"

import * as React from "react"
import { useSearchParams, useRouter, usePathname } from "next/navigation"
import {
  Users,
  Search,
  MoreHorizontal,
  Mail,
  Phone,
  Building,
  MapPin,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
} from "lucide-react"
import {
  getLeads,
  Lead,
  deleteLead,
  type LeadTypeFilter,
} from "@/app/actions/sales-pipeline"
import { getDisplayStatusLabel, getStatusColorClass } from "@/app/lib/pipeline-statuses"
import {
  Card,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { DashboardHeader } from "@/components/dashboard-header"

function getLeadTypeBadge(lead: Lead) {
  const t = lead["type of lead"]
  if (t === "mql" || t === "mqlHubspotList") {
    return (
      <div className="flex flex-col gap-1">
        <Badge className="rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border-blue-200 border w-fit">
          {t === "mqlHubspotList" ? "MQL List" : "MQL"}
        </Badge>
        {lead.mqlLeadNewOrExisting && (
          <Badge className="rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 border-indigo-200 border w-fit">
            {lead.mqlLeadNewOrExisting === "new" ? "New Lead" : "Existing"}
          </Badge>
        )}
      </div>
    )
  }
  if (t === "cold") {
    return <Badge className="rounded-md text-[10px] font-bold bg-orange-50 text-orange-700 border-orange-200 border w-fit">Cold</Badge>
  }
  return <Badge className="rounded-md text-[10px] font-bold bg-slate-50 text-slate-500 border-slate-200 border w-fit">Unknown</Badge>
}

const LEAD_TYPE_OPTIONS: { value: LeadTypeFilter; label: string }[] = [
  { value: "all", label: "All Types" },
  { value: "mql", label: "MQL Campaign" },
  { value: "cold", label: "Cold Outreach" },
]

function ContactsPageContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const fromParam = searchParams.get("from")
  const toParam = searchParams.get("to")
  const leadTypeParam = (searchParams.get("leadType") ?? "all") as LeadTypeFilter

  const [leads, setLeads] = React.useState<Lead[]>([])
  const [loading, setLoading] = React.useState(true)
  const [searchQuery, setSearchQuery] = React.useState("")
  const [currentPage, setCurrentPage] = React.useState(1)
  const itemsPerPage = 10

  function setLeadTypeFilter(value: LeadTypeFilter) {
    const params = new URLSearchParams(searchParams.toString())
    if (value === "all") params.delete("leadType")
    else params.set("leadType", value)
    setCurrentPage(1)
    router.replace(pathname + (params.toString() ? `?${params.toString()}` : ""))
  }

  React.useEffect(() => {
    async function fetchData() {
      setLoading(true)
      try {
        const data = await getLeads(200, 0, fromParam || undefined, toParam || undefined, null, leadTypeParam)
        setLeads(Array.isArray(data) ? data : [])
      } catch (error) {
        console.error("Error fetching leads:", error)
      } finally {
        setLoading(false)
      }
    }
    fetchData()
  }, [fromParam, toParam, leadTypeParam])

  const filteredLeads = (leads || []).filter(lead => {
    const contactName = lead.contact_name || ""
    const companyName = lead.company_name || ""
    const email = lead.email || ""
    const query = (searchQuery || "").toLowerCase()
    return contactName.toLowerCase().includes(query) ||
           companyName.toLowerCase().includes(query) ||
           email.toLowerCase().includes(query)
  })

  const totalPages = Math.max(1, Math.ceil(filteredLeads.length / itemsPerPage))
  const currentLeads = filteredLeads.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <div className="text-center">
          <Users className="mx-auto h-12 w-12 animate-pulse text-muted-foreground/20" />
          <h3 className="mt-4 text-lg font-medium">Loading contacts...</h3>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
      <DashboardHeader />
      <div className="flex flex-col md:flex-row items-center justify-between gap-4 mt-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Contacts</h1>
          <p className="text-muted-foreground text-sm">Manage and organize your prospect list.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search contacts..."
              className="pl-9 w-[200px] md:w-[260px] h-10 rounded-xl"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-10 rounded-xl border-slate-200 font-medium flex items-center gap-2 px-3">
                <span className="text-sm">
                  {LEAD_TYPE_OPTIONS.find(o => o.value === leadTypeParam)?.label ?? "All Types"}
                </span>
                <ChevronDown className="h-4 w-4 text-slate-400" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="rounded-xl border-slate-100 shadow-xl p-1 min-w-[160px]">
              <DropdownMenuRadioGroup value={leadTypeParam} onValueChange={(v) => setLeadTypeFilter(v as LeadTypeFilter)}>
                {LEAD_TYPE_OPTIONS.map(opt => (
                  <DropdownMenuRadioItem key={opt.value} value={opt.value} className="rounded-lg text-sm font-medium cursor-pointer">
                    {opt.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Card className="rounded-2xl border-slate-100 overflow-hidden shadow-sm">
        <Table>
          <TableHeader className="bg-slate-50/50">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-[220px] font-bold text-slate-500 uppercase text-[10px] tracking-widest">Name</TableHead>
              <TableHead className="font-bold text-slate-500 uppercase text-[10px] tracking-widest">Company</TableHead>
              <TableHead className="font-bold text-slate-500 uppercase text-[10px] tracking-widest">Campaign Type</TableHead>
              <TableHead className="font-bold text-slate-500 uppercase text-[10px] tracking-widest">Status</TableHead>
              <TableHead className="font-bold text-slate-500 uppercase text-[10px] tracking-widest">Contact Info</TableHead>
              <TableHead className="font-bold text-slate-500 uppercase text-[10px] tracking-widest">Location</TableHead>
              <TableHead className="text-right font-bold text-slate-500 uppercase text-[10px] tracking-widest">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {currentLeads.map((lead) => (
              <TableRow key={lead.id} className="group hover:bg-slate-50/50">
                <TableCell>
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-600 font-bold text-sm">
                      {lead.contact_name?.charAt(0) || "U"}
                    </div>
                    <div className="flex flex-col">
                      <span className="font-bold text-sm text-slate-900">{lead.contact_name || "Unknown"}</span>
                      <span className="text-xs text-muted-foreground">{lead.job_title || "Lead"}</span>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2 text-sm">
                    <Building className="h-3 w-3 text-slate-400" />
                    <span>{lead.company_name || "N/A"}</span>
                  </div>
                </TableCell>
                <TableCell>
                  {getLeadTypeBadge(lead)}
                </TableCell>
                <TableCell>
                  <Badge
                    variant="secondary"
                    className={cn("rounded-lg font-bold text-[10px] uppercase tracking-tighter border-none", getStatusColorClass(lead.status))}
                  >
                    {getDisplayStatusLabel(lead.status)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Mail className="h-3 w-3" />
                      {lead.email || "N/A"}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Phone className="h-3 w-3" />
                      {lead.phone || "N/A"}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <MapPin className="h-3 w-3" />
                    <span>{[lead.city, lead.state].filter(Boolean).join(", ") || "N/A"}</span>
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="rounded-xl hover:bg-slate-100">
                        <MoreHorizontal className="h-4 w-4 text-slate-400" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="rounded-xl border-slate-100 shadow-xl p-1">
                      <DropdownMenuItem className="rounded-lg text-sm font-medium focus:bg-slate-50 cursor-pointer">
                        View Details
                      </DropdownMenuItem>
                      <DropdownMenuItem className="rounded-lg text-sm font-medium focus:bg-slate-50 cursor-pointer">
                        Edit Lead
                      </DropdownMenuItem>
                      <DropdownMenuItem 
                        className="rounded-lg text-sm font-medium focus:bg-red-50 text-red-600 cursor-pointer"
                        onClick={async () => {
                          if (confirm("Delete this lead?")) {
                            const res = await deleteLead(lead.id)
                            if (res.success) setLeads(prev => prev.filter(l => l.id !== lead.id))
                          }
                        }}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
            {currentLeads.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="text-center py-12 text-muted-foreground italic">
                  No contacts found.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        
        {/* Pagination */}
        <div className="flex items-center justify-between px-6 py-4 border-t bg-slate-50/30">
          <p className="text-xs text-muted-foreground">
            Showing <span className="font-bold text-slate-900">{filteredLeads.length > 0 ? (currentPage - 1) * itemsPerPage + 1 : 0}</span> to <span className="font-bold text-slate-900">{Math.min(currentPage * itemsPerPage, filteredLeads.length)}</span> of <span className="font-bold text-slate-900">{filteredLeads.length}</span> contacts
          </p>
          <div className="flex items-center gap-2">
            <Button 
              variant="outline" 
              size="icon" 
              className="h-8 w-8 rounded-lg"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage(prev => prev - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="flex items-center gap-1">
              {Array.from({ length: totalPages }).map((_, i) => (
                <Button 
                  key={i} 
                  variant={currentPage === i + 1 ? "default" : "ghost"}
                  size="icon"
                  className={cn(
                    "h-8 w-8 rounded-lg text-xs font-bold",
                    currentPage === i + 1 ? "bg-slate-900 text-white" : "text-slate-500 hover:bg-slate-100"
                  )}
                  onClick={() => setCurrentPage(i + 1)}
                >
                  {i + 1}
                </Button>
              ))}
            </div>
            <Button 
              variant="outline" 
              size="icon" 
              className="h-8 w-8 rounded-lg"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage(prev => prev + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}

export default function ContactsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
          <div className="h-14 shrink-0 rounded-t-xl bg-muted/30 animate-pulse" />
          <div className="flex flex-1 items-center justify-center p-8">
            <Users className="mx-auto h-12 w-12 animate-pulse text-muted-foreground/20" />
          </div>
        </div>
      }
    >
      <ContactsPageContent />
    </React.Suspense>
  )
}