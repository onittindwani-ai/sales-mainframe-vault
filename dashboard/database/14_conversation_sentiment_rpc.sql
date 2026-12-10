-- =============================================================================
-- Conversation Sentiment and Quality (Phase 1): heuristic RPCs for AI chatbot.
-- Run after 13_ai_agent_tools_rpc.sql. No new tables or columns; zero LLM at
-- query time. Single CTE pattern: combined text + sentiment + quality_concern.
-- =============================================================================

-- Shared heuristic: one combined text per row (lowercase), sentiment by
-- word-boundary regex (negative overrides positive), quality_concern from
-- call_summary/call_transcript only. Tune keyword lists in comments as needed.

-- 1. get_conversations_by_sentiment: list by sentiment in date range
DROP FUNCTION IF EXISTS get_conversations_by_sentiment(date, date, text, int);
CREATE OR REPLACE FUNCTION get_conversations_by_sentiment(
    p_start_date date,
    p_end_date date,
    p_sentiment text,
    p_limit int DEFAULT 50
)
RETURNS TABLE (
    id uuid,
    lead_id uuid,
    contact_name text,
    company_name text,
    sentiment text,
    snippet text,
    created_at timestamptz
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    WITH base AS (
        SELECT
            c.id,
            c.lead,
            c.created_at,
            c.updated_at,
            c.call_summary,
            c.call_transcript,
            c.all_messages_content,
            COALESCE(c.created_at_date, (c.created_at)::date) AS cdate
        FROM conversations c
        WHERE COALESCE(c.created_at_date, (c.created_at)::date) >= p_start_date
          AND COALESCE(c.created_at_date, (c.created_at)::date) <= p_end_date
    ),
    combined AS (
        SELECT
            b.id,
            b.lead,
            b.created_at,
            b.updated_at,
            b.cdate,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '') || ' ' || COALESCE(b.all_messages_content, '')) AS combined_text,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '')) AS summary_transcript
        FROM base b
    ),
    classified AS (
        SELECT
            c.id,
            c.lead,
            c.created_at,
            c.updated_at,
            c.combined_text,
            c.summary_transcript,
            CASE
                WHEN c.combined_text ~ '\m(angry|pissed|upset|frustrated|terrible|worst|not\s+interested|unsubscribe|stop\s+contacting|hate|fuck|damn|waste|useless|ridiculous|unacceptable|complaint|escalate)\M' THEN 'negative'
                WHEN c.combined_text ~ '\m(interested|sounds\s+good|let''s\s+do\s+it|book\s+it|perfect|great|love\s+to|definitely|yes\s+please|schedule|sign\s+me\s+up)\M' THEN 'positive'
                ELSE 'neutral'
            END AS computed_sentiment,
            (c.summary_transcript ~ '\m(didn''t\s+understand|misunderstanding|wrong\s+information|confused|agent\s+error|system\s+error|technical\s+issue|couldn''t\s+process|repeated\s+the\s+same)\M') AS quality_concern
        FROM combined c
    )
    SELECT
        cl.id,
        l.id AS lead_id,
        l.contact_name,
        l.company_name,
        cl.computed_sentiment AS sentiment,
        left(trim(cl.combined_text), 200) AS snippet,
        cl.created_at
    FROM classified cl
    LEFT JOIN leads l ON cl.lead::uuid = l.id
    WHERE cl.computed_sentiment = lower(trim(p_sentiment))
    ORDER BY cl.updated_at DESC NULLS LAST
    LIMIT greatest(1, least(COALESCE(p_limit, 50), 500));
$$;
COMMENT ON FUNCTION get_conversations_by_sentiment(date, date, text, int) IS 'AI tool: list conversations by heuristic sentiment (positive/negative/neutral) in date range. Use for who was pissed off, most interested.';

-- 2. get_conversation_sentiment_summary: counts by sentiment and quality_concern
DROP FUNCTION IF EXISTS get_conversation_sentiment_summary(date, date);
CREATE OR REPLACE FUNCTION get_conversation_sentiment_summary(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    WITH base AS (
        SELECT
            c.id,
            c.call_summary,
            c.call_transcript,
            c.all_messages_content,
            COALESCE(c.created_at_date, (c.created_at)::date) AS cdate
        FROM conversations c
        WHERE COALESCE(c.created_at_date, (c.created_at)::date) >= p_start_date
          AND COALESCE(c.created_at_date, (c.created_at)::date) <= p_end_date
    ),
    combined AS (
        SELECT
            b.id,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '') || ' ' || COALESCE(b.all_messages_content, '')) AS combined_text,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '')) AS summary_transcript
        FROM base b
    ),
    classified AS (
        SELECT
            CASE
                WHEN combined_text ~ '\m(angry|pissed|upset|frustrated|terrible|worst|not\s+interested|unsubscribe|stop\s+contacting|hate|fuck|damn|waste|useless|ridiculous|unacceptable|complaint|escalate)\M' THEN 'negative'
                WHEN combined_text ~ '\m(interested|sounds\s+good|let''s\s+do\s+it|book\s+it|perfect|great|love\s+to|definitely|yes\s+please|schedule|sign\s+me\s+up)\M' THEN 'positive'
                ELSE 'neutral'
            END AS computed_sentiment,
            (summary_transcript ~ '\m(didn''t\s+understand|misunderstanding|wrong\s+information|confused|agent\s+error|system\s+error|technical\s+issue|couldn''t\s+process|repeated\s+the\s+same)\M') AS quality_concern
        FROM combined
    )
    SELECT jsonb_build_object(
        'positive', count(*) FILTER (WHERE computed_sentiment = 'positive'),
        'negative', count(*) FILTER (WHERE computed_sentiment = 'negative'),
        'neutral', count(*) FILTER (WHERE computed_sentiment = 'neutral'),
        'quality_concern_count', count(*) FILTER (WHERE quality_concern)
    )
    FROM classified;
$$;
COMMENT ON FUNCTION get_conversation_sentiment_summary(date, date) IS 'AI tool: counts by sentiment and quality concern in date range. No LLM at query time.';

-- 3. get_conversations_with_quality_concern: list where heuristic flags AI/agent issue
DROP FUNCTION IF EXISTS get_conversations_with_quality_concern(date, date, int);
CREATE OR REPLACE FUNCTION get_conversations_with_quality_concern(
    p_start_date date,
    p_end_date date,
    p_limit int DEFAULT 50
)
RETURNS TABLE (
    id uuid,
    lead_id uuid,
    contact_name text,
    company_name text,
    sentiment text,
    snippet text,
    quality_reason text,
    created_at timestamptz
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    WITH base AS (
        SELECT
            c.id,
            c.lead,
            c.created_at,
            c.updated_at,
            c.call_summary,
            c.call_transcript,
            c.all_messages_content,
            COALESCE(c.created_at_date, (c.created_at)::date) AS cdate
        FROM conversations c
        WHERE COALESCE(c.created_at_date, (c.created_at)::date) >= p_start_date
          AND COALESCE(c.created_at_date, (c.created_at)::date) <= p_end_date
    ),
    combined AS (
        SELECT
            b.id,
            b.lead,
            b.created_at,
            b.updated_at,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '') || ' ' || COALESCE(b.all_messages_content, '')) AS combined_text,
            lower(COALESCE(b.call_summary, '') || ' ' || COALESCE(b.call_transcript, '')) AS summary_transcript
        FROM base b
    ),
    classified AS (
        SELECT
            c.id,
            c.lead,
            c.created_at,
            c.updated_at,
            c.combined_text,
            CASE
                WHEN c.combined_text ~ '\m(angry|pissed|upset|frustrated|terrible|worst|not\s+interested|unsubscribe|stop\s+contacting|hate|fuck|damn|waste|useless|ridiculous|unacceptable|complaint|escalate)\M' THEN 'negative'
                WHEN c.combined_text ~ '\m(interested|sounds\s+good|let''s\s+do\s+it|book\s+it|perfect|great|love\s+to|definitely|yes\s+please|schedule|sign\s+me\s+up)\M' THEN 'positive'
                ELSE 'neutral'
            END AS computed_sentiment,
            (c.summary_transcript ~ '\m(didn''t\s+understand|misunderstanding|wrong\s+information|confused|agent\s+error|system\s+error|technical\s+issue|couldn''t\s+process|repeated\s+the\s+same)\M') AS quality_concern,
            trim(
                substring(c.summary_transcript from '\m(didn''t\s+understand|misunderstanding|wrong\s+information|confused|agent\s+error|system\s+error|technical\s+issue|couldn''t\s+process|repeated\s+the\s+same)\M')
            ) AS quality_match
        FROM combined c
    )
    SELECT
        cl.id,
        l.id AS lead_id,
        l.contact_name,
        l.company_name,
        cl.computed_sentiment AS sentiment,
        left(trim(cl.combined_text), 200) AS snippet,
        ('keywords: ' || COALESCE(nullif(trim(cl.quality_match), ''), 'possible AI/agent issue')) AS quality_reason,
        cl.created_at
    FROM classified cl
    LEFT JOIN leads l ON cl.lead::uuid = l.id
    WHERE cl.quality_concern
    ORDER BY cl.updated_at DESC NULLS LAST
    LIMIT greatest(1, least(COALESCE(p_limit, 50), 500));
$$;
COMMENT ON FUNCTION get_conversations_with_quality_concern(date, date, int) IS 'AI tool: list conversations where heuristic flags possible AI/agent failure. No LLM at query time.';
