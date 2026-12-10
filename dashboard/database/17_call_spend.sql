-- Total call cost for one lead, in cents. Rebuilt from the dashboard's call site.
CREATE OR REPLACE FUNCTION get_lead_call_spend(p_lead_id text)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(cost_to_show_in_cents), 0) FROM calls_data WHERE lead_id = p_lead_id;
$$;
