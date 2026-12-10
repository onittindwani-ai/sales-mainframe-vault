-- Enable UUID extension
create extension if not exists "uuid-ossp";

-- Companies Table
create table if not exists companies (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  description text,
  address text,
  full_address text,
  location text, -- e.g. "{CITY}, {REGION}"
  phone_number text,
  business_url text, -- Website URL
  google_maps_url text,
  search_keyword text, -- The keyword used to find this company
  created_at timestamptz default now()
);

-- People Table
create table if not exists people (
  id uuid primary key default uuid_generate_v4(),
  company_id uuid references companies(id) on delete cascade,
  full_name text,
  first_name text,
  last_name text,
  job_title text, -- e.g. "CEO", "Owner", "Manager"
  phone_number text, -- Direct line or mobile ideally
  email text,
  linkedin_url text,
  source_url text, -- Where this person was found (e.g. "Team Page", "LinkedIn")
  created_at timestamptz default now()
);

-- Indexes for performance
create index if not exists idx_companies_search_keyword on companies(search_keyword);
create index if not exists idx_people_company_id on people(company_id);

-- RLS Policies (Open for now as it's a backend service, service_role key will bypass RLS)
alter table companies enable row level security;
alter table people enable row level security;

create policy "Enable read access for all users" on companies for select using (true);
create policy "Enable insert for service role only" on companies for insert to service_role with check (true);

create policy "Enable read access for all users" on people for select using (true);
create policy "Enable insert for service role only" on people for insert to service_role with check (true);
