-- =====================================================
-- Lead research table and campaigns schema updates
-- =====================================================

-- Create lead_research table to store research results
CREATE TABLE IF NOT EXISTS lead_research (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    lead_id UUID NOT NULL,
    research_data TEXT,
    urls TEXT[],
    success BOOLEAN DEFAULT false,
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lead_research_lead_id ON lead_research(lead_id);
CREATE INDEX IF NOT EXISTS idx_lead_research_created_at ON lead_research(created_at);

ALTER TABLE lead_research
ADD COLUMN IF NOT EXISTS processed_data TEXT,
ADD COLUMN IF NOT EXISTS summary_insights TEXT,
ADD COLUMN IF NOT EXISTS decision_makers JSONB,
ADD COLUMN IF NOT EXISTS recent_triggers JSONB,
ADD COLUMN IF NOT EXISTS outreach_hooks JSONB;

CREATE INDEX IF NOT EXISTS idx_lead_research_processed ON lead_research USING GIN (decision_makers);
CREATE INDEX IF NOT EXISTS idx_lead_research_triggers ON lead_research USING GIN (recent_triggers);

-- Campaigns: lead_list_id and metadata
ALTER TABLE campaigns
ADD COLUMN IF NOT EXISTS lead_list_id UUID,
ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_campaigns_lead_list_id ON campaigns(lead_list_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status);

-- Optional: add FK to lead_list if table exists (run after lead_list exists)
-- ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS lead_list_id UUID REFERENCES lead_list(id);
UPDATE campaigns SET metadata = '{}'::jsonb WHERE metadata IS NULL;
