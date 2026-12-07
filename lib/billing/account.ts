import { allowanceFor, nextPlan, planForUser, type Allowance } from "./entitle";
import { grantsAccess, type ProviderId } from "./provider";
import { createSupabaseStore, type BillingStore, type ResolvedPlan } from "./subscriptions";

/**
 * Everything the account page and GET /api/v1/account/usage show: the plan in
 * force, where it comes from, how much of its allowance is spent, and the
 * subscription behind it (if any).
 */
export interface AccountSummary {
  plan: { id: string; name: string; source: ResolvedPlan["source"]; until: string | null };
  allowance: Allowance;
  subscription: {
    provider: ProviderId;
    status: string;
    interval: "month" | "year";
    currency: "INR" | "USD";
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    /** The provider has a self-service portal for this customer. */
    manageable: boolean;
  } | null;
  upgrade: { id: string; name: string } | null;
}

export async function accountSummary(
  userId: string,
  now: number = Date.now(),
  store: BillingStore | null = createSupabaseStore(),
): Promise<AccountSummary> {
  const [p, allowance, subs] = await Promise.all([
    planForUser(userId, now, store),
    allowanceFor(userId, now, store),
    store ? store.subscriptionsFor(userId) : Promise.resolve([]),
  ]);

  // The subscription to show: the live one, else the most recently updated
  // (so a lapsed customer still sees what happened to it).
  const sorted = [...subs].sort((a, b) => Date.parse(b.providerUpdatedAt) - Date.parse(a.providerUpdatedAt));
  const sub = sorted.find((s) => grantsAccess(s.status)) ?? sorted[0] ?? null;
  const up = nextPlan(p.plan.id);

  return {
    plan: { id: p.plan.id, name: p.plan.name, source: p.resolved.source, until: p.resolved.until ?? null },
    allowance,
    subscription: sub
      ? {
          provider: sub.provider,
          status: sub.status,
          interval: sub.interval,
          currency: sub.currency,
          currentPeriodEnd: sub.currentPeriodEnd ?? null,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          manageable: Boolean(sub.providerCustomerId),
        }
      : null,
    upgrade: up ? { id: up.id, name: up.name } : null,
  };
}

/** Share of a limit used, 0–100, for a meter. */
export function percentUsed(spent: number, limit: number): number {
  if (limit <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round((spent / limit) * 100)));
}
