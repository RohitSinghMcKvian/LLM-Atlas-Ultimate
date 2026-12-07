/**
 * Subscription plans: the one place tiers, prices and entitlements are defined.
 *
 * Everything downstream reads from here — the pricing page now, and later the
 * plans seed migration, the server-side entitlement check and the billing
 * provider's product mapping — so a price or an allowance changes in one edit.
 *
 * Two kinds of number live here and they mean different things:
 *
 *   * `prices` are what a customer pays. They are DATA, chosen by the owner,
 *     and stay marked `pricesConfirmed: false` until the owner signs them off.
 *   * `allowance` is internal: how much upstream model cost (micro-USD) a plan
 *     may spend per billing period and per rolling burst window. Customers see
 *     these as multiples of the Free plan ("5x Free"), never as raw figures,
 *     because model prices move and the multiple is the promise.
 *
 * Indian recurring payments above INR 15,000 per charge need fresh customer
 * authentication on every renewal (RBI e-mandate rules), so every monthly INR
 * price must stay at or under that line. `validatePlans` enforces it.
 */

export type PlanId = "free" | "starter" | "pro" | "max";
export type Currency = "INR" | "USD";
export type BillingInterval = "month" | "year";

/** The product's verticals, as sold. */
export type Vertical = "learn" | "research" | "develop" | "create" | "agents";

/** Which slice of the model catalog a plan may route to on operator keys. */
export type ModelTier = "free" | "standard" | "premium";

/**
 * Plan-gated features. Keys that match a `lib/flags.ts` flag id share its name
 * so a later PR can enforce flags from the plan.
 */
export type FeatureKey =
  | "deepResearch"
  | "chatSubagents"
  | "artifactsFileGen"
  | "taskLoop"
  | "longContext"
  | "learnCertificates"
  | "cloudSync"
  | "priorityRouting";

export interface PlanAllowance {
  /** Upstream model spend allowed per billing period, in micro-USD. */
  periodMicroUsd: number;
  /** Spend allowed inside one rolling burst window, in micro-USD. */
  burstMicroUsd: number;
  /** Burst window length in hours. */
  burstWindowHours: number;
  /** Most models one Compare run may fan out to. */
  compareLanes: number;
}

export interface PlanPrice {
  /** Price per month when billed monthly, in the currency's minor unit (paise, cents). */
  monthly: number;
  /** Price for a full year when billed annually, in minor units. */
  yearly: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** Higher rank = higher tier. Used for upgrade direction and invariants. */
  rank: number;
  prices: Record<Currency, PlanPrice>;
  verticals: readonly Vertical[];
  modelTiers: readonly ModelTier[];
  features: readonly FeatureKey[];
  allowance: PlanAllowance;
  /** Whether bringing your own provider key is allowed on this plan. */
  byok: boolean;
  /** Plain-language bullets for the pricing page, in display order. */
  highlights: readonly string[];
  /** Shown as the recommended plan on the pricing page. */
  featured?: boolean;
}

/**
 * False until the owner confirms the prices below. The pricing page reads it
 * to label the figures and keep checkout off.
 */
export const pricesConfirmed = false;

/** RBI per-charge ceiling for recurring mandates without re-authentication, in paise. */
export const INR_RECURRING_CEILING = 15_000_00;

const USD = 1_000_000; // micro-USD per dollar

export const PLANS: readonly Plan[] = [
  {
    id: "free",
    name: "Free",
    tagline: "Learn the landscape and try every workspace.",
    rank: 0,
    prices: { INR: { monthly: 0, yearly: 0 }, USD: { monthly: 0, yearly: 0 } },
    verticals: ["learn", "research", "develop"],
    modelTiers: ["free"],
    features: [],
    allowance: { periodMicroUsd: 0.5 * USD, burstMicroUsd: 0.1 * USD, burstWindowHours: 5, compareLanes: 2 },
    byok: true,
    highlights: [
      "All Learn tracks, quizzes and graded practicals",
      "Chat, Code and Compare on free open models",
      "Bring your own API key for any other model",
      "Work saved in this browser",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    tagline: "Daily AI help for study and small projects.",
    rank: 1,
    prices: { INR: { monthly: 399_00, yearly: 3_999_00 }, USD: { monthly: 6_00, yearly: 60_00 } },
    verticals: ["learn", "research", "develop"],
    modelTiers: ["free", "standard"],
    features: ["cloudSync", "learnCertificates"],
    allowance: { periodMicroUsd: 2 * USD, burstMicroUsd: 0.4 * USD, burstWindowHours: 5, compareLanes: 3 },
    byok: true,
    highlights: [
      "Everything in Free",
      "Standard models on Atlas's keys, about 4x Free usage",
      "Work synced to your account across devices",
      "Verifiable Learn certificates",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    tagline: "The full platform for builders and researchers.",
    rank: 2,
    prices: { INR: { monthly: 1_999_00, yearly: 19_999_00 }, USD: { monthly: 20_00, yearly: 200_00 } },
    verticals: ["learn", "research", "develop", "create", "agents"],
    modelTiers: ["free", "standard", "premium"],
    features: [
      "cloudSync",
      "learnCertificates",
      "deepResearch",
      "chatSubagents",
      "artifactsFileGen",
      "taskLoop",
      "longContext",
    ],
    allowance: { periodMicroUsd: 8 * USD, burstMicroUsd: 1.5 * USD, burstWindowHours: 5, compareLanes: 6 },
    byok: true,
    featured: true,
    highlights: [
      "Everything in Starter",
      "Premium models, about 16x Free usage",
      "Deep research with cited reports",
      "Code agent task loop and subagents",
      "Create and Agents workspaces",
    ],
  },
  {
    id: "max",
    name: "Max",
    tagline: "Heavy daily use with priority routing.",
    rank: 3,
    prices: { INR: { monthly: 8_499_00, yearly: 84_999_00 }, USD: { monthly: 100_00, yearly: 1_000_00 } },
    verticals: ["learn", "research", "develop", "create", "agents"],
    modelTiers: ["free", "standard", "premium"],
    features: [
      "cloudSync",
      "learnCertificates",
      "deepResearch",
      "chatSubagents",
      "artifactsFileGen",
      "taskLoop",
      "longContext",
      "priorityRouting",
    ],
    allowance: { periodMicroUsd: 40 * USD, burstMicroUsd: 6 * USD, burstWindowHours: 5, compareLanes: 10 },
    byok: true,
    highlights: [
      "Everything in Pro",
      "About 5x Pro usage",
      "Priority routing when providers are busy",
      "Early access to new verticals",
    ],
  },
];

export function getPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

/** The plan anyone without a subscription is on. */
export const DEFAULT_PLAN: Plan = PLANS[0];

export function planAllowsFeature(plan: Plan, feature: FeatureKey): boolean {
  return plan.features.includes(feature);
}

export function planAllowsVertical(plan: Plan, vertical: Vertical): boolean {
  return plan.verticals.includes(vertical);
}

export function planAllowsModelTier(plan: Plan, tier: ModelTier): boolean {
  return plan.modelTiers.includes(tier);
}

/** Usage relative to the Free plan, rounded for display ("about 16x"). */
export function usageMultiple(plan: Plan, base: Plan = DEFAULT_PLAN): number {
  if (base.allowance.periodMicroUsd <= 0) return 0;
  return Math.round(plan.allowance.periodMicroUsd / base.allowance.periodMicroUsd);
}

/** Percent saved by paying yearly instead of 12 monthly charges. 0 for free plans. */
export function yearlySavingPercent(price: PlanPrice): number {
  const full = price.monthly * 12;
  if (full <= 0) return 0;
  return Math.round((1 - price.yearly / full) * 100);
}

/** Format a minor-unit amount for display. Whole units when there are no fractions. */
export function formatPrice(minor: number, currency: Currency): string {
  const major = minor / 100;
  const whole = Number.isInteger(major);
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(major);
}

/**
 * What one interval's charge is shown as on the pricing page: a per-month
 * figure. Yearly plans round to a whole unit ("₹1,667", not "₹1,666.58"); the
 * exact yearly total is shown beside it.
 */
export function displayMonthly(plan: Plan, currency: Currency, interval: BillingInterval): number {
  const p = plan.prices[currency];
  return interval === "month" ? p.monthly : Math.round(p.yearly / 12 / 100) * 100;
}

/**
 * Invariants the table must hold. Returns a list of problems (empty when valid).
 * Run by the unit tests so a bad edit fails CI rather than reaching customers.
 */
export function validatePlans(plans: readonly Plan[] = PLANS): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const sorted = [...plans].sort((a, b) => a.rank - b.rank);

  for (const p of plans) {
    if (ids.has(p.id)) problems.push(`duplicate plan id ${p.id}`);
    ids.add(p.id);
    if (p.prices.INR.monthly > INR_RECURRING_CEILING) {
      problems.push(`${p.id}: monthly INR price exceeds the RBI recurring ceiling`);
    }
    for (const c of ["INR", "USD"] as const) {
      const pr = p.prices[c];
      if (pr.yearly > pr.monthly * 12) problems.push(`${p.id}: yearly ${c} costs more than 12 months`);
      if ((pr.monthly === 0) !== (pr.yearly === 0)) problems.push(`${p.id}: ${c} free on one interval only`);
    }
    const a = p.allowance;
    if (a.burstMicroUsd > a.periodMicroUsd) problems.push(`${p.id}: burst exceeds period allowance`);
    if (a.burstWindowHours <= 0) problems.push(`${p.id}: burst window must be positive`);
  }

  for (let i = 1; i < sorted.length; i++) {
    const lo = sorted[i - 1];
    const hi = sorted[i];
    if (hi.rank === lo.rank) problems.push(`${lo.id} and ${hi.id} share rank ${hi.rank}`);
    for (const c of ["INR", "USD"] as const) {
      if (hi.prices[c].monthly <= lo.prices[c].monthly) problems.push(`${hi.id}: ${c} price not above ${lo.id}`);
    }
    if (hi.allowance.periodMicroUsd <= lo.allowance.periodMicroUsd) {
      problems.push(`${hi.id}: allowance not above ${lo.id}`);
    }
    for (const f of lo.features) if (!hi.features.includes(f)) problems.push(`${hi.id}: drops feature ${f} from ${lo.id}`);
    for (const v of lo.verticals) if (!hi.verticals.includes(v)) problems.push(`${hi.id}: drops vertical ${v} from ${lo.id}`);
    for (const t of lo.modelTiers) if (!hi.modelTiers.includes(t)) problems.push(`${hi.id}: drops model tier ${t} from ${lo.id}`);
  }
  return problems;
}

/** Whether the public pricing page is switched on for this deployment. */
export function pricingPageEnabled(raw: string | undefined = process.env.NEXT_PUBLIC_ATLAS_PRICING): boolean {
  const v = raw?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}
