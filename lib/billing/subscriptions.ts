import { getSupabaseServer } from "@/lib/supabase/server";
import { grantsAccess, type BillingEvent, type BillingProvider, type ProviderId, type SubscriptionState } from "./provider";

/**
 * Applying provider webhooks, and answering "which plan is this user on?".
 *
 * Webhook rules, the ones that bite in production:
 *   1. Verify the signature over the raw body before anything else.
 *   2. Record the event id first; a redelivery of a processed id is a no-op.
 *   3. Events arrive out of order. A subscription row stores the event time
 *      of the change it reflects, and an older event never overwrites it.
 *
 * Storage sits behind `BillingStore` so the same logic runs against Supabase in
 * production and an in-memory store in tests.
 */

export interface StoredSubscription extends SubscriptionState {
  providerUpdatedAt: string;
}

export interface Grant {
  userId: string;
  planId: string;
  startsAt: string;
  expiresAt?: string | null;
}

export interface BillingStore {
  /** Insert the event id. Returns false if it was already recorded and processed. */
  claimEvent(provider: ProviderId, eventId: string, type: string): Promise<boolean>;
  markProcessed(provider: ProviderId, eventId: string, error?: string): Promise<void>;
  getSubscription(provider: ProviderId, providerSubscriptionId: string): Promise<StoredSubscription | null>;
  upsertSubscription(sub: StoredSubscription): Promise<void>;
  subscriptionsFor(userId: string): Promise<StoredSubscription[]>;
  grantsFor(userId: string): Promise<Grant[]>;
}

export type WebhookResult =
  | { ok: true; applied: number; duplicates: number; stale: number }
  | { ok: false; status: 400 | 401; error: string };

/** Verify, parse and apply one webhook delivery. */
export async function handleWebhook(
  provider: BillingProvider,
  store: BillingStore,
  rawBody: string,
  headers: Headers,
): Promise<WebhookResult> {
  if (!(await provider.verifyWebhook(rawBody, headers))) {
    return { ok: false, status: 401, error: "invalid signature" };
  }
  let events: BillingEvent[];
  try {
    events = provider.parseWebhook(rawBody, headers);
  } catch {
    return { ok: false, status: 400, error: "unparseable body" };
  }

  let applied = 0;
  let duplicates = 0;
  let stale = 0;
  for (const ev of events) {
    if (!(await store.claimEvent(provider.id, ev.eventId, ev.type))) {
      duplicates++;
      continue;
    }
    try {
      if (ev.kind === "subscription") {
        const current = await store.getSubscription(provider.id, ev.state.providerSubscriptionId);
        if (current && Date.parse(current.providerUpdatedAt) > Date.parse(ev.occurredAt)) {
          stale++;
        } else {
          await store.upsertSubscription({ ...ev.state, provider: provider.id, providerUpdatedAt: ev.occurredAt });
          applied++;
        }
      }
      await store.markProcessed(provider.id, ev.eventId);
    } catch (e) {
      await store.markProcessed(provider.id, ev.eventId, e instanceof Error ? e.message : "apply failed");
      throw e;
    }
  }
  return { ok: true, applied, duplicates, stale };
}

export interface ResolvedPlan {
  planId: string;
  source: "subscription" | "grant" | "default";
  /** When the paid access currently in force ends, if known. */
  until?: string;
}

/**
 * The plan in force for a user right now: the highest-ranked plan among their
 * access-granting subscriptions and unexpired grants, else the default.
 *
 * A canceled subscription still grants access until its period ends — the
 * customer paid for that time.
 */
export function resolvePlan(
  subs: readonly StoredSubscription[],
  grants: readonly Grant[],
  rankOf: (planId: string) => number,
  defaultPlanId: string,
  now: number = Date.now(),
): ResolvedPlan {
  const candidates: ResolvedPlan[] = [];

  for (const s of subs) {
    const end = s.currentPeriodEnd ? Date.parse(s.currentPeriodEnd) : undefined;
    const live = grantsAccess(s.status) || (s.status === "canceled" && end !== undefined && end > now);
    if (!live) continue;
    if (rankOf(s.planId) < 0) continue;
    candidates.push({ planId: s.planId, source: "subscription", until: s.currentPeriodEnd });
  }
  for (const g of grants) {
    if (Date.parse(g.startsAt) > now) continue;
    if (g.expiresAt && Date.parse(g.expiresAt) <= now) continue;
    if (rankOf(g.planId) < 0) continue;
    candidates.push({ planId: g.planId, source: "grant", until: g.expiresAt ?? undefined });
  }

  if (candidates.length === 0) return { planId: defaultPlanId, source: "default" };
  return candidates.reduce((best, c) => (rankOf(c.planId) > rankOf(best.planId) ? c : best));
}

// ── Stores ──────────────────────────────────────────────────────────────────

export function createMemoryStore(): BillingStore & {
  events: Map<string, { processed: boolean; error?: string }>;
  addGrant(g: Grant): void;
} {
  const events = new Map<string, { processed: boolean; error?: string }>();
  const subs = new Map<string, StoredSubscription>();
  const grants: Grant[] = [];
  const key = (p: string, id: string) => `${p}|${id}`;
  return {
    events,
    addGrant(g) {
      grants.push(g);
    },
    async claimEvent(p, id) {
      const k = key(p, id);
      const existing = events.get(k);
      if (existing?.processed && !existing.error) return false;
      events.set(k, { processed: false });
      return true;
    },
    async markProcessed(p, id, error) {
      events.set(key(p, id), { processed: true, error });
    },
    async getSubscription(p, id) {
      return subs.get(key(p, id)) ?? null;
    },
    async upsertSubscription(s) {
      subs.set(key(s.provider, s.providerSubscriptionId), s);
    },
    async subscriptionsFor(userId) {
      return [...subs.values()].filter((s) => s.userId === userId);
    },
    async grantsFor(userId) {
      return grants.filter((g) => g.userId === userId);
    },
  };
}

interface SubRow {
  user_id: string;
  plan_id: string;
  billing_interval: SubscriptionState["interval"];
  currency: SubscriptionState["currency"];
  status: SubscriptionState["status"];
  provider: ProviderId;
  provider_customer_id: string | null;
  provider_subscription_id: string;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  mandate_status: string | null;
  provider_updated_at: string;
}

const SUB_COLUMNS =
  "user_id, plan_id, billing_interval, currency, status, provider, provider_customer_id, provider_subscription_id, current_period_start, current_period_end, cancel_at_period_end, mandate_status, provider_updated_at";

function fromRow(r: SubRow): StoredSubscription {
  return {
    userId: r.user_id,
    planId: r.plan_id,
    interval: r.billing_interval,
    currency: r.currency,
    status: r.status,
    provider: r.provider,
    providerCustomerId: r.provider_customer_id ?? undefined,
    providerSubscriptionId: r.provider_subscription_id,
    currentPeriodStart: r.current_period_start ?? undefined,
    currentPeriodEnd: r.current_period_end ?? undefined,
    cancelAtPeriodEnd: r.cancel_at_period_end,
    mandateStatus: r.mandate_status ?? undefined,
    providerUpdatedAt: r.provider_updated_at,
  };
}

/** Supabase-backed store (service role, migration 0017). Null when unconfigured. */
export function createSupabaseStore(): BillingStore | null {
  const db = getSupabaseServer();
  if (!db) return null;
  return {
    async claimEvent(provider, eventId, type) {
      const { error } = await db.from("webhook_events").insert({ provider, event_id: eventId, type });
      if (!error) return true;
      // 23505 = unique violation: seen before. Retry only if it never finished cleanly.
      if (error.code !== "23505") throw new Error(error.message);
      const { data } = await db
        .from("webhook_events")
        .select("processed_at, error")
        .eq("provider", provider)
        .eq("event_id", eventId)
        .maybeSingle();
      return !data?.processed_at || Boolean(data.error);
    },
    async markProcessed(provider, eventId, error) {
      await db
        .from("webhook_events")
        .update({ processed_at: new Date().toISOString(), error: error ?? null })
        .eq("provider", provider)
        .eq("event_id", eventId);
    },
    async getSubscription(provider, id) {
      const { data, error } = await db
        .from("subscriptions")
        .select(SUB_COLUMNS)
        .eq("provider", provider)
        .eq("provider_subscription_id", id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? fromRow(data as SubRow) : null;
    },
    async upsertSubscription(s) {
      const { error } = await db.from("subscriptions").upsert(
        {
          user_id: s.userId,
          plan_id: s.planId,
          billing_interval: s.interval,
          currency: s.currency,
          status: s.status,
          provider: s.provider,
          provider_customer_id: s.providerCustomerId ?? null,
          provider_subscription_id: s.providerSubscriptionId,
          current_period_start: s.currentPeriodStart ?? null,
          current_period_end: s.currentPeriodEnd ?? null,
          cancel_at_period_end: s.cancelAtPeriodEnd,
          mandate_status: s.mandateStatus ?? null,
          provider_updated_at: s.providerUpdatedAt,
        },
        { onConflict: "provider,provider_subscription_id" },
      );
      if (error) throw new Error(error.message);
    },
    async subscriptionsFor(userId) {
      const { data, error } = await db.from("subscriptions").select(SUB_COLUMNS).eq("user_id", userId);
      if (error) return [];
      return (data as SubRow[]).map(fromRow);
    },
    async grantsFor(userId) {
      const { data, error } = await db
        .from("entitlement_grants")
        .select("user_id, plan_id, starts_at, expires_at")
        .eq("user_id", userId);
      if (error || !data) return [];
      return (data as { user_id: string; plan_id: string; starts_at: string; expires_at: string | null }[]).map(
        (g) => ({ userId: g.user_id, planId: g.plan_id, startsAt: g.starts_at, expiresAt: g.expires_at }),
      );
    },
  };
}
