/**
 * AI Chatbot: OpenAI tool definitions and mapping to Supabase RPCs.
 * Used by app/api/ai-chat to build tools array and execute tool calls.
 */

export const AI_SYSTEM_PROMPT = `You are a helpful data assistant for a sales and outreach platform. Answer questions about leads, appointments, campaigns, conversations, calls, emails, and SMS using the provided tools. Always use tools to fetch real data—do not make up numbers.
You have a get_current_date tool—call it at the start of any question that involves dates (e.g. "last 7 days", "this month", "today") so you know today's date and can compute correct start_date and end_date in YYYY-MM-DD. For "last 7 days" use end_date=today and start_date=7 days before today. For "this month" use the first and last day of the current month. Never guess the current date; always use get_current_date when the answer depends on it. Summarize results in 1-3 short sentences with key numbers.`

/** Returns the current date in YYYY-MM-DD for injection into the system prompt (server time). */
export function getCurrentDateForPrompt(): string {
  return new Date().toISOString().split("T")[0]!
}

const dateParam = (desc: string) => ({
  type: "string" as const,
  description: desc,
  format: "date",
})

const optionalDate = () => ({
  type: "string" as const,
  description: "Optional. YYYY-MM-DD. Omit for all time.",
  format: "date",
})

/** OpenAI function definitions for chat completions API */
export const OPENAI_TOOLS: Array<{
  type: "function"
  function: {
    name: string
    description: string
    parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] }
  }
}> = [
  {
    type: "function",
    function: {
      name: "get_current_date",
      description: "Get the current date (server date) in YYYY-MM-DD. Call this whenever the user asks about 'today', 'last 7 days', 'this month', 'this week', or any relative date range, so you can pass correct start_date and end_date to other tools.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_dashboard_summary",
      description: "Summary of calls, emails, SMS totals, cost, duration, appointments, and total leads in a date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start date YYYY-MM-DD"), end_date: dateParam("End date YYYY-MM-DD") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_hot_leads",
      description: "Top N engaged leads in a date range.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Max number of leads (default 10)" },
          start_date: optionalDate(),
          end_date: optionalDate(),
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_outreach_trends",
      description: "Daily series: calls_sent, emails_sent, sms_sent, appointments_booked per day.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start date"), end_date: dateParam("End date") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_all_analytics",
      description: "Full analytics blob: calls, emails, SMS, pipeline, regions, agents in date range.",
      parameters: {
        type: "object",
        properties: { start_date: optionalDate(), end_date: optionalDate() },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_lead_details",
      description: "Full details for one lead: contact, conversations, calls, followups, sms_queue. Use after get_lead_search to get lead_id.",
      parameters: {
        type: "object",
        properties: { lead_id: { type: "string", description: "Lead UUID as string" } },
        required: ["lead_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_leads_pipeline",
      description: "Paginated leads by pipeline stage. Status: appointmentbooked, offerrejected, interested, voicemail, contacted.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Page size" },
          offset: { type: "number", description: "Offset for pagination" },
          start_date: optionalDate(),
          end_date: optionalDate(),
          status: { type: "string", description: "Optional. One of: appointmentbooked, offerrejected, interested, voicemail, contacted" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_leads_pipeline_count",
      description: "Count of leads for pipeline filters (date range and optional status).",
      parameters: {
        type: "object",
        properties: { start_date: optionalDate(), end_date: optionalDate(), status: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_funnel_stats",
      description: "Raw funnel: status to count (DB status values).",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversations",
      description: "List conversations with lead info. Optional filters: date range, status, conversation_type, search.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number" },
          offset: { type: "number" },
          start_date: optionalDate(),
          end_date: optionalDate(),
          status: { type: "string" },
          conversation_type: { type: "string" },
          search: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversation_by_id",
      description: "Single conversation detail by ID.",
      parameters: {
        type: "object",
        properties: { conversation_id: { type: "string", description: "Conversation UUID" } },
        required: ["conversation_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversations_by_sentiment",
      description: "List conversations by sentiment (positive/negative/neutral) in date range. Use for 'who was pissed off', 'most interested leads'.",
      parameters: {
        type: "object",
        properties: {
          start_date: dateParam("Start date YYYY-MM-DD"),
          end_date: dateParam("End date YYYY-MM-DD"),
          sentiment: { type: "string", description: "One of: positive, negative, neutral" },
          limit: { type: "number", description: "Max results (default 50)" },
        },
        required: ["start_date", "end_date", "sentiment"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversation_sentiment_summary",
      description: "Count of conversations by sentiment and by quality concern in date range. Use for 'how many negative this week'.",
      parameters: {
        type: "object",
        properties: {
          start_date: dateParam("Start date YYYY-MM-DD"),
          end_date: dateParam("End date YYYY-MM-DD"),
        },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversations_with_quality_concern",
      description: "List conversations where the AI/agent may have failed or caused confusion (heuristic keywords in summary/transcript).",
      parameters: {
        type: "object",
        properties: {
          start_date: dateParam("Start date YYYY-MM-DD"),
          end_date: dateParam("End date YYYY-MM-DD"),
          limit: { type: "number", description: "Max results (default 50)" },
        },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_summary",
      description: "Per-campaign: leads_count, contacted_count, appointments. Pass leadlist (e.g. leadlist_6_segment_a).",
      parameters: {
        type: "object",
        properties: {
          leadlist: { type: "string", description: "Campaign/leadlist identifier" },
          start_date: optionalDate(),
          end_date: optionalDate(),
        },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_leads",
      description: "Leads for a campaign (leadlist). Pagination and optional status.",
      parameters: {
        type: "object",
        properties: {
          leadlist: { type: "string" },
          limit: { type: "number" },
          offset: { type: "number" },
          start_date: optionalDate(),
          end_date: optionalDate(),
          status: { type: "string" },
        },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_leads_count",
      description: "Count of leads for a campaign with optional filters.",
      parameters: {
        type: "object",
        properties: { leadlist: { type: "string" }, start_date: optionalDate(), end_date: optionalDate(), status: { type: "string" } },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_calls",
      description: "Call aggregates for a campaign in date range.",
      parameters: {
        type: "object",
        properties: { leadlist: { type: "string" }, start_date: optionalDate(), end_date: optionalDate() },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_emails",
      description: "Email aggregates for a campaign in date range.",
      parameters: {
        type: "object",
        properties: { leadlist: { type: "string" }, start_date: optionalDate(), end_date: optionalDate() },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_sms",
      description: "SMS aggregates for a campaign in date range.",
      parameters: {
        type: "object",
        properties: { leadlist: { type: "string" }, start_date: optionalDate(), end_date: optionalDate() },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_region_performance",
      description: "Region performance: region, total_leads, appointments. Optional date range and limit.",
      parameters: {
        type: "object",
        properties: { limit: { type: "number" }, start_date: optionalDate(), end_date: optionalDate() },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_ai_agent_performance",
      description: "Per-agent stats: calls, duration, cost, appointments in date range.",
      parameters: {
        type: "object",
        properties: { start_date: optionalDate(), end_date: optionalDate() },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_appointments_count",
      description: "Total and per-channel (from_calls, from_emails, from_sms) appointment counts in date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_appointments_booked_today",
      description: "How many appointments booked today and a short list of leads. No parameters.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_new_leads_count",
      description: "Count of new leads created in date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_leads_count_by_display_stage",
      description: "Funnel by 5 display stages: appointment booked, offer rejected, interested, voicemail, contacted.",
      parameters: {
        type: "object",
        properties: { start_date: optionalDate(), end_date: optionalDate() },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_conversations_count",
      description: "Count conversations in date range. Optional status filter.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End"), status: { type: "string" } },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_calls_summary",
      description: "Call volume, duration, cost, appointments from calls_data in date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_available_leadlists",
      description: "List of campaign/leadlist identifiers. No parameters.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_efficiency",
      description: "Campaign summary plus conversion_rate_pct (appointments/contacted).",
      parameters: {
        type: "object",
        properties: {
          leadlist: { type: "string" },
          start_date: optionalDate(),
          end_date: optionalDate(),
        },
        required: ["leadlist"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_analytics_daily_breakdown",
      description: "Per-day breakdown: calls, emails, SMS, appointments, new leads. For 'breakdown past month'.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_first_touch_summary",
      description: "Count of leads first contacted by call vs email vs SMS in date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_lead_search",
      description: "Search leads by contact name, company name, or email. Returns id for get_lead_details.",
      parameters: {
        type: "object",
        properties: {
          search: { type: "string", description: "Search string" },
          limit: { type: "number", description: "Max results (default 20)" },
        },
        required: ["search"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_email_sms_rates",
      description: "Email open/reply rates and SMS reply rate in date range.",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_recent_appointments",
      description: "List of recent appointments with lead info.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number" },
          start_date: optionalDate(),
          end_date: optionalDate(),
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_daily_appointments",
      description: "Appointments count per day in date range (for trends).",
      parameters: {
        type: "object",
        properties: { start_date: dateParam("Start"), end_date: dateParam("End") },
        required: ["start_date", "end_date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_top_campaigns_by_appointments",
      description: "Campaigns ranked by appointment count in date range.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "number" },
          start_date: optionalDate(),
          end_date: optionalDate(),
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_contacts_reached_today",
      description: "How many calls/emails/SMS and distinct leads contacted today. No parameters.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "run_read_only_query",
      description: "Execute a single read-only SQL SELECT. Use when no other tool fits. Query must be one SELECT only.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Single PostgreSQL SELECT query" } },
        required: ["query"],
      },
    },
  },
]

/** Map OpenAI tool name -> Supabase RPC name */
export const TOOL_TO_RPC: Record<string, string> = {
  get_dashboard_summary: "get_dashboard_summary_stats",
  get_hot_leads: "get_hot_leads_analytics",
  get_outreach_trends: "get_outreach_performance_trends",
  get_all_analytics: "get_all_analytics_data",
  get_lead_details: "get_lead_full_details",
  get_leads_pipeline: "get_leads_by_pipeline_stage",
  get_leads_pipeline_count: "get_leads_count_for_pipeline",
  get_funnel_stats: "get_funnel_stats",
  get_conversations: "get_conversations_with_leads",
  get_conversation_by_id: "get_conversation_by_id",
  get_conversations_by_sentiment: "get_conversations_by_sentiment",
  get_conversation_sentiment_summary: "get_conversation_sentiment_summary",
  get_conversations_with_quality_concern: "get_conversations_with_quality_concern",
  get_campaign_summary: "get_campaign_summary_by_leadlist",
  get_campaign_leads: "get_leads_by_leadlist",
  get_campaign_leads_count: "get_leads_count_by_leadlist",
  get_campaign_calls: "get_call_analytics_by_leadlist",
  get_campaign_emails: "get_email_analytics_by_leadlist",
  get_campaign_sms: "get_sms_analytics_by_leadlist",
  get_region_performance: "get_region_performance_stats",
  get_ai_agent_performance: "get_ai_agent_performance_stats",
  get_appointments_count: "get_appointments_count",
  get_appointments_booked_today: "get_appointments_booked_today",
  get_new_leads_count: "get_new_leads_count",
  get_leads_count_by_display_stage: "get_leads_count_by_display_stage",
  get_conversations_count: "get_conversations_count",
  get_calls_summary: "get_calls_summary",
  get_available_leadlists: "get_available_leadlists",
  get_campaign_efficiency: "get_campaign_efficiency",
  get_analytics_daily_breakdown: "get_analytics_daily_breakdown",
  get_first_touch_summary: "get_first_touch_summary",
  get_lead_search: "get_lead_search",
  get_email_sms_rates: "get_email_sms_rates",
  get_recent_appointments: "get_recent_appointments",
  get_daily_appointments: "get_daily_appointments",
  get_top_campaigns_by_appointments: "get_top_campaigns_by_appointments",
  get_contacts_reached_today: "get_contacts_reached_today",
  run_read_only_query: "run_read_only_query",
}

/** Build Supabase RPC params from tool name and OpenAI args (camelCase/snake_case -> p_*). */
export function toolArgsToRpcParams(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    start_date: "p_start_date",
    end_date: "p_end_date",
    lead_id: "p_lead_id",
    conversation_id: "p_conversation_id",
    leadlist: "p_leadlist",
    limit: "p_limit",
    offset: "p_offset",
    status: "p_status",
    conversation_type: "p_conversation_type",
    search: "p_search",
    query: "p_query",
    sentiment: "p_sentiment",
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === "") continue
    const key = map[k] ?? "p_" + k
    out[key] = v
  }
  // RPCs that need p_limit/p_offset with defaults
  if (toolName === "get_hot_leads" && out.p_limit === undefined) out.p_limit = 10
  if ((toolName === "get_leads_pipeline" || toolName === "get_campaign_leads") && out.p_limit === undefined) out.p_limit = 50
  if ((toolName === "get_leads_pipeline" || toolName === "get_campaign_leads") && out.p_offset === undefined) out.p_offset = 0
  if (toolName === "get_conversations" && out.p_limit === undefined) out.p_limit = 50
  if (toolName === "get_conversations" && out.p_offset === undefined) out.p_offset = 0
  if (toolName === "get_region_performance" && out.p_limit === undefined) out.p_limit = 10
  if (toolName === "get_lead_search" && out.p_limit === undefined) out.p_limit = 20
  if (toolName === "get_recent_appointments" && out.p_limit === undefined) out.p_limit = 20
  if (toolName === "get_top_campaigns_by_appointments" && out.p_limit === undefined) out.p_limit = 10
  if (toolName === "get_conversations_by_sentiment" && out.p_limit === undefined) out.p_limit = 50
  if (toolName === "get_conversations_with_quality_concern" && out.p_limit === undefined) out.p_limit = 50
  return out
}
