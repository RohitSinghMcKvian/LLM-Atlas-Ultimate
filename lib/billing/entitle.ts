import { DEFAULT_PLAN, PLANS, getPlan, type Plan } from "./plans";
import { spendSince } from "./ledger";
import { createSupabaseStore, resolvePlan, type BillingStore, type ResolvedPlan } from "./subscriptions";

/**
 * Plan allowances, enforced on the server.
 *
 * A signed-in user's calls on the operator's keys spend from their plan's
 * allowance (micro-USD of list-price model cost, recorded in the usage
 * ledger). Two limits apply, the same shape the big assistants use:
 *
 *   * a **period** allowance, reset each billing period (calendar month for
 *     users without a subscription), and
 *   * a **burst** allowance over a rolling window (5 hours by default), so one
 *     afternoon cannot consume a month.
 *
 * BYOK calls never count. Anonymous callers are not metered here — whether
 * they may call at all is the sign-in gate's job (`ATLAS_REQUIRE_AUTH`).
 *
 * Enforcement is opt-in with `ATLAS_ENFORCE_PLANS=1`, so a self-hosted install
 * behaves exactly as before. With it off, usage is still recorded, which is
 * what lets an operator look at real spend before choosing allowances.
 */

export function plansEnforced(raw: string | undefined = process.env.ATLAS_ENFORCE_PLANS): boolean {
  const v = raw?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

const rankOf = (id: string) => getPlan(id)?.rank ?? -1;

export interface PlanForUser {
  plan: Plan;
  resolved: ResolvedPlan;
  /** Start of the current allowance period, epoch ms. */
  periodStart: number;
  /** When the period allowance resets, epoch ms. */
  periodEnd: number;
}

/** First instant of the UTC calendar month containing `now`, and of the next. */
export function calendarMonth(now: number): { start: number; end: number } {
  const d = new Date(now);
  return {
    start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
    end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
  };
}

/** The plan in force for a user, and its current period. */
export async function planForUser(
  userId: string,
  now: number = Date.now(),
  store: BillingStore | null = createSupabaseStore(),
): Promise<PlanForUser> {
  const month = calendarMonth(now);
  if (!store) {
    return { plan: DEFAULT_PLAN, resolved: { planId: DEFAULT_PLAN.id, source: "default" }, periodStart: month.start, periodEnd: month.end };
  }
  const [subs, grants] = await Promise.all([store.subscriptionsFor(userId), store.grantsFor(userId)]);
  const resolved = resolvePlan(subs, grants, rankOf, DEFAULT_PLAN.id, now);
  const plan = getPlan(resolved.planId) ?? DEFAULT_PLAN;

  // A paid subscription's allowance follows its billing period; everyone else
  // resets on the calendar month.
  if (resolved.source === "subscription") {
    const sub = subs.find(
      (s) => s.planId === resolved.planId && s.currentPeriodStart && s.currentPeriodEnd,
    );
    const start = sub?.currentPeriodStart ? Date.parse(sub.currentPeriodStart) : NaN;
    const end = sub?.currentPeriodEnd ? Date.parse(sub.currentPeriodEnd) : NaN;
    if (Number.isFinite(start) && Number.isFinite(end) && start <= now && now < end) {
      return { plan, resolved, periodStart: start, periodEnd: end };
    }
  }
  return { plan, resolved, periodStart: month.start, periodEnd: month.end };
}

export interface Allowance {
  planId: string;
  planName: string;
  periodSpent: number;
  periodLimit: number;
  periodResetsAt: number;
  burstSpent: number;
  burstLimit: number;
  burstWindowHours: number;
}

export type AllowanceCheck =
  | { ok: true; allowance: Allowance }
  | { ok: false; allowance: Allowance; limit: "period" | "burst"; resetsAt: number };

/** Pure decision, given what has been spent. */
export function decideAllowance(a: Allowance, now: number): AllowanceCheck {
  if (a.periodSpent >= a.periodLimit) {
    return { ok: false, allowance: a, limit: "period", resetsAt: a.periodResetsAt };
  }
  if (a.burstSpent >= a.burstLimit) {
    // The rolling window frees up gradually; the honest bound is "within the
    // window length", and the client shows it as an upper bound.
    return { ok: false, allowance: a, limit: "burst", resetsAt: now + a.burstWindowHours * 3_600_000 };
  }
  return { ok: true, allowance: a };
}

/** Current allowance state for a user. */
export async function allowanceFor(
  userId: string,
  now: number = Date.now(),
  store?: BillingStore | null,
): Promise<Allowance> {
  const p = await planForUser(userId, now, store === undefined ? createSupabaseStore() : store);
  const windowMs = p.plan.allowance.burstWindowHours * 3_600_000;
  const [periodSpent, burstSpent] = await Promise.all([
    spendSince(userId, p.periodStart),
    spendSince(userId, now - windowMs),
  ]);
  return {
    planId: p.plan.id,
    planName: p.plan.name,
    periodSpent,
    periodLimit: p.plan.allowance.periodMicroUsd,
    periodResetsAt: p.periodEnd,
    burstSpent,
    burstLimit: p.plan.allowance.burstMicroUsd,
    burstWindowHours: p.plan.allowance.burstWindowHours,
  };
}

/** Whether a user may start another operator-funded call. */
export async function checkAllowance(
  userId: string,
  now: number = Date.now(),
  store?: BillingStore | null,
): Promise<AllowanceCheck> {
  return decideAllowance(await allowanceFor(userId, now, store), now);
}

/** The next plan up, for the upgrade prompt. Null on the top plan. */
export function nextPlan(planId: string): Plan | null {
  const current = getPlan(planId);
  if (!current) return null;
  return [...PLANS].sort((a, b) => a.rank - b.rank).find((p) => p.rank > current.rank) ?? null;
}

/**
 * The 402 every metered route returns when a plan's allowance is spent.
 * One shape, so the client can show one upgrade prompt.
 */
export function planLimitResponse(check: Extract<AllowanceCheck, { ok: false }>): Response {
  const up = nextPlan(check.allowance.planId);
  const when = new Date(check.resetsAt).toISOString();
  const message =
    check.limit === "burst"
      ? `You've hit the short-term usage limit on the ${check.allowance.planName} plan. It frees up over the next ${check.allowance.burstWindowHours} hours.`
      : `You've used this period's allowance on the ${check.allowance.planName} plan. It resets on ${when.slice(0, 10)}.`;
  return Response.json(
    {
      error: up ? `${message} Upgrade to ${up.name} for more, or add your own API key.` : `${message} You can add your own API key to keep going.`,
      code: "plan_limit",
      limit: check.limit,
      plan: check.allowance.planId,
      resetsAt: when,
      upgradePlan: up?.id ?? null,
      upgradeUrl: "/pricing",
    },
    {
      status: 402,
      headers: {
        "cache-control": "no-store",
        "Retry-After": String(Math.max(1, Math.ceil((check.resetsAt - Date.now()) / 1000))),
      },
    },
  );
}
