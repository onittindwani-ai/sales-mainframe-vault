"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import { X, Mail, Phone, Globe, Linkedin, Calendar, User, Building, MapPin, Briefcase, MessageSquare, Clock, CheckCircle, XCircle, AlertCircle, ExternalLink, Copy, Check, ArrowRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useToast } from "@/hooks/use-toast"
import { format } from "date-fns"
import { useRouter } from "next/navigation"
import { getConversations, type ConversationData } from "@/app/actions/conversations"

interface LeadDetailPanelProps {
  isOpen: boolean
  onClose: () => void
  lead: any
}

export default function LeadDetailPanel({ isOpen, onClose, lead }: LeadDetailPanelProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [activities, setActivities] = useState<any[]>([])
  const [loadingActivities, setLoadingActivities] = useState(false)
  const { toast } = useToast()
  const router = useRouter()
  const activitiesSignatureRef = useRef<string>("")

  // Load activities (conversations) for this lead - with flicker prevention
  useEffect(() => {
    if (isOpen && lead?.id) {
      loadActivities()
    } else {
      // Clear activities when panel closes
      setActivities([])
      activitiesSignatureRef.current = ""
    }
  }, [isOpen, lead?.id])

  const loadActivities = async () => {
    setLoadingActivities(true)
    try {
      const conversations = await getConversations()
      // Filter conversations for this lead
      const leadConversations = conversations.filter((conv: ConversationData) => {
        const leadId = typeof conv.lead === 'object' ? conv.lead?.id : conv.lead
        return leadId === lead.id || leadId === lead.id?.toString()
      })

      // Transform conversations into activities
      const activitiesList = leadConversations.map((conv: ConversationData) => {
        const activityType = conv.conversation_type || 'email'
        const hasCall = conv.call_transcript
        const hasEmail = conv.email_content
        const hasSMS = conv.all_messages_content

        let title = "Activity"
        let icon = MessageSquare
        let status = "Completed"
        let statusColor = "var(--status-booked)"
        let iconBg = "var(--accent-blue)"

        if (hasCall) {
          title = "Call Completed"
          icon = Phone
          iconBg = "var(--accent-blue)"
        } else if (hasEmail) {
          title = "Email Sent"
          icon = Mail
          iconBg = "var(--accent-green)"
        } else if (hasSMS) {
          title = "SMS Sent"
          icon = MessageSquare
          iconBg = "var(--accent-yellow)"
        }

        return {
          id: conv.id,
          title,
          date: conv.created_at,
          description: hasCall ? "Call conversation completed" : hasEmail ? "Email sent to lead" : "SMS sent to lead",
          type: activityType,
          conversation: conv,
          icon,
          iconBg,
          status,
          statusColor,
        }
      })

      // Sort by date (newest first)
      activitiesList.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())

      // Prevent flickering by only updating if data actually changed
      const newSignature = JSON.stringify(activitiesList.map(a => a.id))
      if (activitiesSignatureRef.current !== newSignature) {
        activitiesSignatureRef.current = newSignature
        setActivities(activitiesList)
      }
    } catch (error) {
      console.error("Error loading activities:", error)
    } finally {
      setLoadingActivities(false)
    }
  }

  const handleActivityClick = (activity: any) => {
    // Navigate to conversations page with conversation ID
    const conversationId = activity.conversation?.id || activity.id
    if (conversationId) {
      router.push(`/conversations?conversationId=${conversationId}`)
    } else {
      router.push('/conversations')
    }
    onClose()
  }

  if (!isOpen || !lead) return null

  const copyToClipboard = async (text: string, fieldName: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedField(fieldName)
      toast({
        title: "Copied to clipboard",
        description: `${fieldName} copied successfully`,
      })
      setTimeout(() => setCopiedField(null), 2000)
    } catch (err) {
      toast({
        title: "Failed to copy",
        description: "Could not copy to clipboard",
        variant: "destructive",
      })
    }
  }

  const formatValue = (value: any): string => {
    if (value === null || value === undefined || value === "") return "Not provided"
    if (typeof value === "boolean") return value ? "Yes" : "No"
    if (typeof value === "object") return JSON.stringify(value, null, 2)
    return String(value)
  }

  const getLeadDisplay = (lead: any) => {
    const contactName = (lead?.contact_name || lead?.name || "").trim()
    const companyName = (lead?.company_name || lead?.company || "").trim()
    const phoneNumber = (lead?.phone || lead?.work_number || lead?.personal_phone_number || "").trim()

    if (contactName) return { title: contactName, subtext: companyName || phoneNumber || "Contact" }
    if (companyName) return { title: companyName, subtext: phoneNumber || "Company" }
    if (phoneNumber) return { title: phoneNumber, subtext: "Phone" }
    return { title: lead?.id ? `Lead ${lead.id.substring(0, 8)}` : "No Info", subtext: "Lead" }
  }

  const getStatusColor = (status: string) => {
    switch (status?.toLowerCase()) {
      case "new":
        return "bg-gray-50 text-gray-700 border-gray-200"
      case "contacted":
        return "bg-blue-50 text-blue-700 border-blue-200"
      case "appointment booked":
        return "bg-blue-50 text-blue-700 border-blue-200"
      case "replied":
        return "bg-amber-50 text-amber-700 border-amber-200"
      case "booked":
        return "bg-emerald-50 text-emerald-700 border-emerald-200"
      default:
        return "bg-gray-50 text-gray-700 border-gray-200"
    }
  }

  return (
    <>
      {/* Backdrop - Click outside to close */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/20 z-40"
          onClick={onClose}
        />
      )}

      {/* Side Panel */}
      <div
        className={`fixed right-0 top-0 h-full w-full max-w-2xl bg-background border-l border-border shadow-2xl z-50 transform transition-transform duration-300 ease-out ${isOpen ? "translate-x-0" : "translate-x-full"
          }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col h-full">
          {/* Header */}
          <div className="flex items-center justify-between p-6 border-b flex-shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-primary/10 rounded-full flex items-center justify-center">
                <User className="w-6 h-6 text-primary" />
              </div>
              <div>
                <h2 className="text-2xl font-bold">{getLeadDisplay(lead).title}</h2>
                <p className="text-muted-foreground">{getLeadDisplay(lead).subtext}</p>
              </div>
            </div>
            <Button variant="ghost" size="icon" onClick={onClose} className="transition-transform hover:rotate-90">
              <X className="w-5 h-5" />
            </Button>
          </div>

          {/* Content - Scrollable */}
          <ScrollArea className="flex-1 min-h-0">
            <div className="p-6 space-y-6">
              {/* Basic Information */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <User className="w-5 h-5" />
                    Basic Information
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Full Name</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm">{formatValue(lead.contact_name)}</span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => copyToClipboard(lead.contact_name || "", "Full Name")}
                        >
                          {copiedField === "Full Name" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Email</label>
                      <div className="flex items-center gap-2">
                        <Mail className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.email)}</span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => copyToClipboard(lead.email || "", "Email")}
                        >
                          {copiedField === "Email" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Phone</label>
                      <div className="flex items-center gap-2">
                        <Phone className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.phone)}</span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => copyToClipboard(lead.phone || "", "Phone")}
                        >
                          {copiedField === "Phone" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Called or Not</label>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={lead.called_or_not ? "bg-green-50 text-green-700 border-green-200" : "bg-gray-50 text-gray-700 border-gray-200"}>
                          {formatValue(lead.called_or_not)}
                        </Badge>
                      </div>
                    </div>
                    <div className="space-y-2 col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Status</label>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={getStatusColor(lead.status)}>
                          {lead.status || "Unknown"}
                        </Badge>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Campaign Type Identity */}
              {(() => {
                const t = lead["type of lead"]
                const isMql = t === "mql" || t === "mqlHubspotList"
                const isCold = t === "cold"
                if (!t && !lead.cold_sms_status) return null
                return (
                  <Card className={`transition-all border-2 ${isMql ? "border-blue-200 bg-blue-50/50" : isCold ? "border-orange-200 bg-orange-50/50" : "border-slate-200"}`}>
                    <CardHeader className="pb-3">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <Briefcase className="w-4 h-4" />
                        Campaign Identity
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className={`text-[11px] font-bold border ${isMql ? "bg-blue-100 text-blue-800 border-blue-300" : isCold ? "bg-orange-100 text-orange-800 border-orange-300" : "bg-slate-100 text-slate-600 border-slate-300"}`}>
                          {isMql ? (t === "mqlHubspotList" ? "MQL HubSpot List" : "MQL Campaign") : isCold ? "Cold Outreach" : "Unclassified"}
                        </Badge>
                        {isMql && lead.mqlLeadNewOrExisting && (
                          <Badge className="text-[11px] font-bold border bg-indigo-100 text-indigo-800 border-indigo-300">
                            {lead.mqlLeadNewOrExisting === "new" ? "New Lead" : "Existing Lead"}
                          </Badge>
                        )}
                        {isCold && lead.cold_sms_status && lead.cold_sms_status !== "pending" && (
                          <Badge className="text-[11px] font-bold border bg-amber-100 text-amber-800 border-amber-300">
                            Cold SMS: {lead.cold_sms_status}
                          </Badge>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-sm">
                        {isMql && lead.outreach_status && (
                          <div>
                            <span className="text-xs text-muted-foreground block">Outreach Status</span>
                            <span className="font-medium capitalize">{lead.outreach_status}</span>
                          </div>
                        )}
                        {isMql && lead.mql_current_step && (
                          <div>
                            <span className="text-xs text-muted-foreground block">Current Step</span>
                            <span className="font-medium">{lead.mql_current_step}</span>
                          </div>
                        )}
                        {isCold && lead.cold_email_replied_to && (
                          <div className="col-span-2">
                            <Badge className="text-[11px] font-bold border bg-green-100 text-green-800 border-green-300">
                              Replied to cold email
                            </Badge>
                          </div>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })()}

              {/* Company Information */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Building className="w-5 h-5" />
                    Company Information
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Company Name</label>
                      <div className="flex items-center gap-2">
                        <Building className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.company_name)}</span>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">City</label>
                      <div className="flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.city)}</span>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">State</label>
                      <div className="flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.state)}</span>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Country</label>
                      <div className="flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.country)}</span>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Website</label>
                      <div className="flex items-center gap-2">
                        <Globe className="w-4 h-4 text-muted-foreground" />
                        {lead.website ? (
                          <a
                            href={lead.website.startsWith('http') ? lead.website : `https://${lead.website}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-primary hover:underline flex items-center gap-1"
                          >
                            {formatValue(lead.website)}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-sm">{formatValue(lead.website)}</span>
                        )}
                        {lead.website && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.website || "", "Website")}
                          >
                            {copiedField === "Website" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">LinkedIn</label>
                      <div className="flex items-center gap-2">
                        <Linkedin className="w-4 h-4 text-muted-foreground" />
                        {lead.linkedin ? (
                          <a
                            href={lead.linkedin.startsWith('http') ? lead.linkedin : `https://${lead.linkedin}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-primary hover:underline flex items-center gap-1"
                          >
                            {formatValue(lead.linkedin)}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-sm">{formatValue(lead.linkedin)}</span>
                        )}
                        {lead.linkedin && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.linkedin || "", "LinkedIn")}
                          >
                            {copiedField === "LinkedIn" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Email Engagement */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Mail className="w-5 h-5" />
                    Email Engagement
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Email Sent</label>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={lead.email_sent ? "bg-green-50 text-green-700 border-green-200" : "bg-gray-50 text-gray-700 border-gray-200"}>
                          {formatValue(lead.email_sent)}
                        </Badge>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Email Sequence Started</label>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={lead.email_sequence_started ? "bg-blue-50 text-blue-700 border-blue-200" : "bg-gray-50 text-gray-700 border-gray-200"}>
                          {formatValue(lead.email_sequence_started)}
                        </Badge>
                      </div>
                    </div>
                    <div className="space-y-2 col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Email Opened Count</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">{formatValue(lead.email_opened_count)}</span>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* SMS Engagement */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <MessageSquare className="w-5 h-5" />
                    SMS Engagement
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">SMS Replied To or Not</label>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={lead.sms_replied_to_or_not ? "bg-green-50 text-green-700 border-green-200" : "bg-gray-50 text-gray-700 border-gray-200"}>
                          {formatValue(lead.sms_replied_to_or_not)}
                        </Badge>
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">SMS Messages Sent</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm">{formatValue(lead.sms_messages_sent)}</span>
                      </div>
                    </div>
                    <div className="space-y-2 col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Last SMS Sent</label>
                      <div className="flex items-center gap-2">
                        <div className="bg-muted/50 p-3 rounded-md flex-1">
                          <p className="text-sm whitespace-pre-wrap break-words">{formatValue(lead.last_sms_sent)}</p>
                        </div>
                        {lead.last_sms_sent && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.last_sms_sent || "", "Last SMS Sent")}
                          >
                            {copiedField === "Last SMS Sent" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Appointment & Contact */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Calendar className="w-5 h-5" />
                    Appointment & Contact
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">Appointment Booked For</label>
                      <div className="flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-muted-foreground" />
                        <span className="text-sm">{formatValue(lead.appointment_booked_for)}</span>
                        {lead.appointment_booked_for && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.appointment_booked_for || "", "Appointment Booked For")}
                          >
                            {copiedField === "Appointment Booked For" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium text-muted-foreground">HubSpot Contact VID</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-mono">{formatValue(lead.hubspot_contact_vid)}</span>
                        {lead.hubspot_contact_vid && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.hubspot_contact_vid || "", "HubSpot Contact VID")}
                          >
                            {copiedField === "HubSpot Contact VID" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="space-y-2 col-span-2">
                      <label className="text-sm font-medium text-muted-foreground">Account Used to Contact Them</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm">{formatValue(lead.eaccount_used_to_contact_them)}</span>
                        {lead.eaccount_used_to_contact_them && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6"
                            onClick={() => copyToClipboard(lead.eaccount_used_to_contact_them || "", "Account Used to Contact Them")}
                          >
                            {copiedField === "Account Used to Contact Them" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Activity Timeline */}
              <Card className="transition-all hover:shadow-md">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Clock className="w-5 h-5" />
                    Activity Timeline
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {loadingActivities ? (
                    <div className="flex items-center justify-center py-8">
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
                    </div>
                  ) : activities.length > 0 ? (
                    <div className="space-y-4">
                      {activities.map((activity, index) => {
                        const Icon = activity.icon
                        const activityDate = new Date(activity.date)
                        return (
                          <div
                            key={activity.id}
                            onClick={() => handleActivityClick(activity)}
                            className="flex gap-4 p-4 rounded-lg border border-border hover:bg-muted/50 cursor-pointer transition-colors group"
                          >
                            <div
                              className="rounded-lg p-2 h-fit flex-shrink-0"
                              style={{ backgroundColor: activity.iconBg }}
                            >
                              <Icon className="w-5 h-5 text-white" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-start justify-between gap-2 mb-1">
                                <h4 className="font-semibold text-sm">{activity.title}</h4>
                                <Badge
                                  className="text-white border-0 text-xs"
                                  style={{ backgroundColor: activity.statusColor }}
                                >
                                  {activity.status}
                                </Badge>
                              </div>
                              <p className="text-xs text-muted-foreground mb-2">
                                {format(activityDate, "MMM d, yyyy, h:mm a")}
                              </p>
                              <p className="text-sm text-foreground mb-2">{activity.description}</p>
                              <div className="flex items-center gap-2 text-xs text-muted-foreground group-hover:text-primary transition-colors">
                                <span>View in Conversations</span>
                                <ArrowRight className="w-3 h-3" />
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="text-center py-8 text-muted-foreground">
                      <Clock className="w-12 h-12 mx-auto mb-3 opacity-50" />
                      <p className="text-sm">No activities found for this lead</p>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Call Summary (if exists) */}
              {lead.call_summary && (
                <Card className="transition-all hover:shadow-md">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <MessageSquare className="w-5 h-5" />
                      Call Summary
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="bg-muted/50 p-3 rounded-md">
                      <p className="text-sm whitespace-pre-wrap">{formatValue(lead.call_summary)}</p>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          </ScrollArea>
        </div>
      </div>
    </>
  )
}

