-- Who owns a new Salesforce Lead. Lookup order: state rule, source rule, default (both null).
-- owner_ids are Salesforce User Ids (never Queues); rr_counter drives round-robin.
create table routing_rules (
  id bigserial primary key,
  state text,
  source text,
  owner_ids text[] not null check (cardinality(owner_ids) > 0),
  rr_counter bigint not null default 0,
  unique nulls not distinct (state, source)
);

alter table leads_inbox add column owner_id text;
