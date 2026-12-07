-- LLM Atlas — per-user usage ledger (subscription foundations, plan step 1.3).
--
-- One row per completed model call that a signed-in user made, priced in
-- micro-USD from the catalog. It is the record that plan allowances, the
-- account usage page and, later, billing all read. It is deliberately separate
-- from the operator quota counters (`usage_counters`, PR #24): those count how
-- much of a *provider key's* free tier is left, this counts what each *person*
-- spent.
--
-- Shape:
--   * `cost_micro_usd` is a bigint: integer micro-dollars never round, and a
--     sum over a month stays exact.
--   * `byok` rows are recorded for the user's own history but never count
--     against an allowance — the user paid the provider directly.
--   * `idempotency_key` is unique, so a retried write of the same call records
--     it once.
--
-- Access: a user may read their own rows and nothing else. There is no insert,
-- update or delete policy at all: rows are written only by the server with the
-- service-role key (which bypasses RLS), so a client cannot erase or forge its
-- own usage.
--
-- Reverse with 0016_usage_events_down.sql.

create table if not exists usage_events (
  id               bigint generated always as identity primary key,
  user_id          uuid not null references auth.users(id) on delete cascade,
  route            text not null,
  vertical         text not null default 'develop'
                   check (vertical in ('learn', 'research', 'develop', 'create', 'agents')),
  model_id         text,
  provider         text,
  input_tokens     integer not null default 0 check (input_tokens >= 0),
  output_tokens    integer not null default 0 check (output_tokens >= 0),
  cost_micro_usd   bigint  not null default 0 check (cost_micro_usd >= 0),
  estimated        boolean not null default false,
  byok             boolean not null default false,
  idempotency_key  text not null unique,
  created_at       timestamptz not null default now()
);

create index if not exists usage_events_user_time_idx on usage_events(user_id, created_at desc);

alter table usage_events enable row level security;

drop policy if exists usage_events_select_own on usage_events;
create policy usage_events_select_own on usage_events
  for select using (user_id = auth.uid());

-- Allowance spend for one user since a point in time, excluding BYOK.
-- `security invoker`: a signed-in caller can only ever sum their own rows,
-- because RLS still applies; the server calls it with the service role.
create or replace function usage_spend_since(uid uuid, since timestamptz)
returns bigint
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(cost_micro_usd), 0)::bigint
  from usage_events
  where user_id = uid and created_at >= since and not byok;
$$;
