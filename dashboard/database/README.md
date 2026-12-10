# Database schema and scripts

Run in order:

1. **01_auth.sql** – Users, sessions, password reset, email verification tokens, RLS, triggers, cleanup functions.
2. **02_email_verification_standalone.sql** – Optional; re-run safe fixes for email verification indexes/policies. Skip if 01_auth.sql was run once.
3. **03_research_and_campaigns.sql** – `lead_research` table and `campaigns` columns (lead_list_id, metadata).
4. … (04 through 12 as needed for dashboard, pipeline, conversations, leadlist campaigns, AI read-only query).
5. **13_ai_agent_tools_rpc.sql** – AI chatbot tools: appointments count/today, new leads, funnel by display stage, conversations count, calls summary, leadlists, campaign efficiency, daily breakdown, first-touch, lead search, email/SMS rates, recent appointments, daily appointments, top campaigns, contacts reached today. Run after 12.
6. **14_conversation_sentiment_rpc.sql** – Conversation sentiment and quality (Phase 1): heuristic RPCs for get_conversations_by_sentiment, get_conversation_sentiment_summary, get_conversations_with_quality_concern. No new tables; zero LLM at query time. Run after 13.
7. **15_remove_replied_from_pipeline.sql** – Pipeline has 5 stages only (replied removed). **Required for Sales Pipeline and Campaigns:** status filter "Contacted" uses display status (call initiated, SMS sent, etc.). Run after 14.
8. **16_fix_contacted_status_conversations.sql** – **Required for Conversations:** list and count use same 5-stage display status so "Contacted" works. Run after 15. Run both 15 and 16 so Contacted works in Conversations, Sales Pipeline, and Campaigns.
