-- Run after server/database and before the other files here.
-- Rebuilt from how the dashboard uses them. The original database no longer exists.
CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text,
  status text NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS created_at_date date;
