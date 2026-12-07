-- LLM Atlas — subscriptions, manual plan grants and webhook idempotency
-- (subscription foundations, plan steps 1.7 and 1.13).
--
-- Plans themselves are not a table. Tiers, prices and entitlements live in
-- `lib/billing/plans.ts`, which is the one source the pricing page, the
-- entitlement check and the provider product mapping read. The database only
-- records *who is on which plan, through which provider, until when*.
--
-- Two billing providers can be live at once (Razorpay for Indian customers and
-- a merchant of record elsewhere), so every provider-side id is scoped by a
-- `provider` column and unique per provider.
--
-- Access: users may read their own subscription and grant rows. Nothing is
-- client-writable — subscriptions change only from verified provider webhooks
-- and admin actions on the server (service role). `webhook_events` has RLS on
-- and no policies at all, so it is invisible to clients.
--
-- Reverse with 0017_subscriptions_down.sql.

create table if not exists subscriptions (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null references auth.users(id) on delete cascade,
  plan_id                   text not null,
  billing_interval          text not null default 'month' check (billing_interval in ('month', 'year')),
  currency                  text not null default 'USD' check (currency in ('INR', 'USD')),
  status                    text not null
                            check (status in ('incomplete', 'trialing', 'active', 'past_due', 'paused', 'canceled')),
  provider                  text not null
                            check (provider in ('razorpay', 'paddle', 'dodo', 'polar', 'fake')),
  provider_customer_id      text,
  provider_subscription_id  text not null,
  current_period_start      timestamptz,
  current_period_end        timestamptz,
  cancel_at_period_end      boolean not null default false,
  -- RBI e-mandate state for Indian recurring payments (Razorpay), null elsewhere.
  mandate_status            text,
  -- Provider event time of the last applied change. Webhooks arrive unordered;
  -- an older event must not overwrite a newer state.
  provider_updated_at       timestamptz not null default now(),
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  unique (provider, provider_subscription_id)
);

create index if not exists subscriptions_user_idx on subscriptions(user_id);

alter table subscriptions enable row level security;

drop policy if exists subscriptions_select_own on subscriptions;
create policy subscriptions_select_own on subscriptions
  for select using (user_id = auth.uid());

-- Reuses touch_updated_at() from 0001_init.sql.
drop trigger if exists subscriptions_touch on subscriptions;
create trigger subscriptions_touch before update on subscriptions
  for each row execute function touch_updated_at();

-- Plans given by an admin without payment: beta users, comps, manual invoices.
create table if not exists entitlement_grants (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  plan_id     text not null,
  reason      text,
  granted_by  uuid references auth.users(id) on delete set null,
  starts_at   timestamptz not null default now(),
  expires_at  timestamptz,
  created_at  timestamptz not null default now(),
  check (expires_at is null or expires_at > starts_at)
);

create index if not exists entitlement_grants_user_idx on entitlement_grants(user_id);

alter table entitlement_grants enable row level security;

drop policy if exists entitlement_grants_select_own on entitlement_grants;
create policy entitlement_grants_select_own on entitlement_grants
  for select using (user_id = auth.uid());

-- Every provider webhook is inserted here before it is processed. The primary
-- key makes a redelivered event a no-op.
create table if not exists webhook_events (
  provider      text not null,
  event_id      text not null,
  type          text not null,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  error         text,
  primary key (provider, event_id)
);

alter table webhook_events enable row level security;
