# AI Agent Tools Registry

This document lists every RPC function available as a **tool** for the AI chatbot. The agent should choose the tool that best matches the user's question and pass the correct parameters (dates as `YYYY-MM-DD`, status as normalized value when applicable).

## Parameter conventions

- **start_date / end_date**: `date` in `YYYY-MM-DD`. Omit or pass `null` where the RPC allows "all time".
- **status**: Use normalized form for pipeline/conversation filters: `appointmentbooked`, `offerrejected`, `replied`, `interested`, `voicemail`, `contacted`. Or empty string / null for "all".
- **leadlist**: Campaign identifier from `leads.leadlist_used` (e.g. `leadlist_6_segment_a`). Use `get_available_leadlists` to discover values.
- **lead_id**: UUID as string (from `leads.id` or `get_lead_search`).

---

## Existing RPCs (already in DB, expose as tools)

| Tool name | RPC | Parameters | Use when |
|-----------|-----|------------|----------|
| `get_dashboard_summary` | `get_dashboard_summary_stats` | start_date, end_date | Summary of calls/emails/SMS totals, cost, duration, appointments, total leads in range |
| `get_hot_leads` | `get_hot_leads_analytics` | limit, start_date, end_date | Top N engaged leads in date range |
| `get_outreach_trends` | `get_outreach_performance_trends` | start_date, end_date | Daily series: calls_sent, emails_sent, sms_sent, appointments_booked |
| `get_all_analytics` | `get_all_analytics_data` | start_date, end_date | Full analytics: calls, emails, SMS, pipeline, regions, agents |
| `get_lead_details` | `get_lead_full_details` | lead_id (text) | Full lead + conversations, calls, followups, sms_queue |
| `get_leads_pipeline` | `get_leads_by_pipeline_stage` | limit, offset, start_date, end_date, status | Paginated leads by pipeline stage |
| `get_leads_pipeline_count` | `get_leads_count_for_pipeline` | start_date, end_date, status | Count of leads for pipeline filters |
| `get_funnel_stats` | `get_funnel_stats` | start_date, end_date | Raw status → count (DB status values) |
| `get_conversations` | `get_conversations_with_leads` | limit, offset, start_date, end_date, status, conversation_type, search | List conversations with lead info |
| `get_conversation_by_id` | `get_conversation_by_id` | conversation_id | Single conversation detail |
| `get_conversations_by_sentiment` | `get_conversations_by_sentiment` | start_date, end_date, sentiment (positive/negative/neutral), limit | List conversations by heuristic sentiment; use for "who was pissed off", "most interested leads" |
| `get_conversation_sentiment_summary` | `get_conversation_sentiment_summary` | start_date, end_date | Counts by sentiment and quality_concern in date range; use for "how many negative this week" |
| `get_conversations_with_quality_concern` | `get_conversations_with_quality_concern` | start_date, end_date, limit | List conversations where heuristic flags possible AI/agent failure; use for "which conversation did the AI mess up" |
| `get_campaign_summary` | `get_campaign_summary_by_leadlist` | leadlist, start_date, end_date | Per-campaign: leads_count, contacted_count, appointments |
| `get_campaign_leads` | `get_leads_by_leadlist` | leadlist, limit, offset, start_date, end_date, status | Leads for a campaign |
| `get_campaign_leads_count` | `get_leads_count_by_leadlist` | leadlist, start_date, end_date, status | Count for campaign + filters |
| `get_campaign_calls` | `get_call_analytics_by_leadlist` | leadlist, start_date, end_date | Call aggregates for campaign |
| `get_campaign_emails` | `get_email_analytics_by_leadlist` | leadlist, start_date, end_date | Email aggregates for campaign |
| `get_campaign_sms` | `get_sms_analytics_by_leadlist` | leadlist, start_date, end_date | SMS aggregates for campaign |
| `get_region_performance` | `get_region_performance_stats` | limit, start_date, end_date | Region, total_leads, appointments |
| `get_ai_agent_performance` | `get_ai_agent_performance_stats` | start_date, end_date | Per-agent: calls, duration, cost, appointments |
| `run_read_only_query` | `run_read_only_query` | query (text) | Fallback: single SELECT only, limit 500, 10s timeout |

---

## Conversation sentiment (file: `database/14_conversation_sentiment_rpc.sql`)

Heuristic-based; no LLM at query time. Word-boundary regex on `call_summary`, `call_transcript`, `all_messages_content` for sentiment; quality concern from summary/transcript only.

| Tool name | RPC | Parameters | Use when |
|-----------|-----|------------|----------|
| `get_conversations_by_sentiment` | `get_conversations_by_sentiment` | start_date, end_date, sentiment, limit | "Who was pissed off this week?", "Most interested leads?" |
| `get_conversation_sentiment_summary` | `get_conversation_sentiment_summary` | start_date, end_date | "How many negative conversations in the last 7 days?" |
| `get_conversations_with_quality_concern` | `get_conversations_with_quality_concern` | start_date, end_date, limit | "Which conversations did the AI mess up?" |

---

## New RPCs (file: `database/13_ai_agent_tools_rpc.sql`)

| Tool name | RPC | Parameters | Use when |
|-----------|-----|------------|----------|
| `get_appointments_count` | `get_appointments_count` | start_date, end_date | Total and per-channel (calls, emails, sms) appointment counts in range |
| `get_appointments_booked_today` | `get_appointments_booked_today` | — | "Did any get booked today?" – count + short list |
| `get_new_leads_count` | `get_new_leads_count` | start_date, end_date | Count of new leads created in range |
| `get_leads_count_by_display_stage` | `get_leads_count_by_display_stage` | start_date, end_date | Funnel by 6 display stages (appointment booked, offer rejected, replied, interested, voicemail, contacted) |
| `get_conversations_count` | `get_conversations_count` | start_date, end_date, status | Count conversations in range (optional status) |
| `get_calls_summary` | `get_calls_summary` | start_date, end_date | Call volume, duration, cost, appointments from calls_data |
| `get_available_leadlists` | `get_available_leadlists` | — | List campaign/leadlist identifiers for "which campaigns exist" |
| `get_campaign_efficiency` | `get_campaign_efficiency` | leadlist, start_date, end_date | Campaign summary + conversion_rate_pct (appointments/contacted) |
| `get_analytics_daily_breakdown` | `get_analytics_daily_breakdown` | start_date, end_date | Per-day: calls, emails, SMS, appointments, new leads – "breakdown past month" |
| `get_first_touch_summary` | `get_first_touch_summary` | start_date, end_date | Count of leads first contacted by call vs email vs SMS |
| `get_lead_search` | `get_lead_search` | search (text), limit | Search leads by name, company, or email; returns id for get_lead_details |
| `get_email_sms_rates` | `get_email_sms_rates` | start_date, end_date | Email open/reply rates, SMS reply rate |
| `get_recent_appointments` | `get_recent_appointments` | limit, start_date, end_date | List of recent appointments with lead info |
| `get_daily_appointments` | `get_daily_appointments` | start_date, end_date | Appointments count per day (trends) |
| `get_top_campaigns_by_appointments` | `get_top_campaigns_by_appointments` | limit, start_date, end_date | Campaigns ranked by appointment count |
| `get_contacts_reached_today` | `get_contacts_reached_today` | — | How many calls/emails/SMS and distinct leads contacted today |

---

## Example user questions → tool mapping

- "How many appointments in the last 7 days?" → `get_appointments_count(start_date, end_date)`
- "Did any get booked today?" → `get_appointments_booked_today()`
- "How many leads in the pipeline in stage X?" → `get_leads_count_by_display_stage` or `get_leads_pipeline_count(..., status)`
- "New leads this month?" → `get_new_leads_count(start_date, end_date)`
- "How many conversations?" → `get_conversations_count(start_date, end_date)`
- "Calls summary / minutes / cost last week?" → `get_calls_summary(start_date, end_date)`
- "Which campaigns exist?" → `get_available_leadlists()`
- "How efficient is campaign X?" → `get_campaign_efficiency(leadlist, start_date, end_date)`
- "Breakdown for the past month?" → `get_analytics_daily_breakdown(start_date, end_date)`
- "Find lead {LEAD_NAME} / company {COMPANY_NAME}" → `get_lead_search(search, limit)` then `get_lead_details(lead_id)`
- "Email open rate last 30 days?" → `get_email_sms_rates(start_date, end_date)`
- "Who got booked recently?" → `get_recent_appointments(limit, start_date, end_date)`
- "Top campaigns by appointments?" → `get_top_campaigns_by_appointments(limit, start_date, end_date)`
- "How many people did we reach today?" → `get_contacts_reached_today()`
- "Which leads were pissed off this week?" → `get_current_date` then `get_conversations_by_sentiment(start_date, end_date, negative, limit)`
- "Most interested this week?" → `get_conversations_by_sentiment(..., positive, limit)`
- "How many negative conversations in the last 7 days?" → `get_current_date` then `get_conversation_sentiment_summary(start_date, end_date)`
- "Which conversations did the AI mess up?" → `get_conversations_with_quality_concern(start_date, end_date, limit)`
