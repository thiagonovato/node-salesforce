create table leads_inbox (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  external_lead_id text not null,
  payload jsonb not null,
  first_name text,
  last_name text,
  email text,
  phone_e164 text not null,
  state text,
  postal_code text,
  campaign text,
  ad_id text,
  status text not null default 'pending' check (status in ('pending', 'synced', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  sf_lead_id text,
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_lead_id)
);

create index leads_inbox_status_next_attempt_idx on leads_inbox (status, next_attempt_at);

create table consent_records (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads_inbox (id),
  source text not null,
  external_lead_id text not null,
  phone_e164 text,
  consent_given boolean,
  consent_text text,
  consent_timestamp timestamptz,
  ip text,
  user_agent text,
  page_url text,
  certificate_url text,
  decision text not null check (decision in ('accepted', 'rejected')),
  reason text,
  created_at timestamptz not null default now()
);

create function consent_records_block_changes() returns trigger as $$
begin
  raise exception 'consent_records is insert-only';
end;
$$ language plpgsql;

create trigger consent_records_insert_only
  before update or delete on consent_records
  for each row execute function consent_records_block_changes();

create table dnc_numbers (
  phone_e164 text primary key,
  added_at timestamptz not null default now()
);
