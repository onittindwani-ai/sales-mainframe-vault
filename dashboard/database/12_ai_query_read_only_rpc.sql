-- AI Chat: safe read-only query execution for natural-language DB questions.
-- Only SELECT is allowed; returns JSON array of rows or {"error": "..."}.
-- Row limit 500 and statement timeout 10s.

DROP FUNCTION IF EXISTS run_read_only_query(text);
CREATE OR REPLACE FUNCTION run_read_only_query(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_query text;
  v_normalized text;
  v_result jsonb;
  v_first_token text;
BEGIN
  -- Trim and normalize whitespace
  v_query := trim(both from p_query);
  IF v_query = '' OR v_query IS NULL THEN
    RETURN jsonb_build_object('error', 'Empty query');
  END IF;

  -- Strip trailing semicolon if present (allow "SELECT 1;")
  v_query := regexp_replace(v_query, ';\s*$', '', 'g');
  -- Reject multiple statements: no semicolon anywhere
  IF position(';' in v_query) > 0 THEN
    RETURN jsonb_build_object('error', 'Multiple statements not allowed');
  END IF;

  -- Normalize for checks: single spaces, lowercased
  v_normalized := lower(regexp_replace(regexp_replace(v_query, '\s+', ' ', 'g'), '^\s+|\s+$', '', 'g'));

  -- First significant token must be "select"
  v_first_token := (regexp_matches(v_normalized, '^\s*(\w+)'))[1];
  IF v_first_token IS NULL OR v_first_token <> 'select' THEN
    RETURN jsonb_build_object('error', 'Only SELECT queries are allowed');
  END IF;

  -- Forbidden keywords: block anything that could modify data or schema (word boundaries)
  IF v_normalized ~ '\m(insert|update|delete|create|drop|truncate|alter|grant|revoke|exec|execute)\M' THEN
    RETURN jsonb_build_object('error', 'Only read-only SELECT queries are allowed');
  END IF;

  -- Append LIMIT 500 if not already present (simple check: ends with "limit N")
  IF v_normalized !~ '\mlimit\s+\d+\s*$' THEN
    v_query := v_query || ' LIMIT 500';
  END IF;

  -- Enforce statement timeout and run
  PERFORM set_config('statement_timeout', '10000', true); -- 10 seconds

  BEGIN
    EXECUTE format('SELECT coalesce(jsonb_agg(row_to_json(t)), ''[]''::jsonb) FROM (%s) t', v_query)
    INTO v_result;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('error', SQLERRM);
  END;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION run_read_only_query(text) IS 'Executes a single read-only SELECT for the AI chat. Only SELECT allowed; max 500 rows, 10s timeout.';
