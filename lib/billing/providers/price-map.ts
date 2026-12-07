import type { BillingInterval, ProviderId } from "../provider";

/**
 * Which provider-side price (Paddle) or plan (Razorpay) id sells which Atlas
 * plan and interval.
 *
 * Read from env so ids differ between sandbox and live without a code change:
 *
 *   ATLAS_PADDLE_PRICE_PRO_MONTH=pri_...
 *   ATLAS_RAZORPAY_PLAN_PRO_YEAR=plan_...
 *
 * The reverse lookup lets a webhook name the plan even when the custom data
 * Atlas attached at checkout is missing (a subscription changed in the
 * provider's dashboard, say).
 */

const PREFIX: Partial<Record<ProviderId, string>> = {
  paddle: "ATLAS_PADDLE_PRICE_",
  razorpay: "ATLAS_RAZORPAY_PLAN_",
};

export function priceEnvKey(provider: ProviderId, planId: string, interval: BillingInterval): string | null {
  const prefix = PREFIX[provider];
  if (!prefix) return null;
  return `${prefix}${planId.toUpperCase()}_${interval.toUpperCase()}`;
}

export function priceIdFor(
  provider: ProviderId,
  planId: string,
  interval: BillingInterval,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const key = priceEnvKey(provider, planId, interval);
  const v = key ? env[key]?.trim() : undefined;
  return v || null;
}

export function planForPriceId(
  provider: ProviderId,
  priceId: string,
  env: Record<string, string | undefined> = process.env,
): { planId: string; interval: BillingInterval } | null {
  const prefix = PREFIX[provider];
  if (!prefix || !priceId) return null;
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(prefix) || v?.trim() !== priceId) continue;
    const m = /^(.+)_(MONTH|YEAR)$/.exec(k.slice(prefix.length));
    if (m) return { planId: m[1].toLowerCase(), interval: m[2] === "YEAR" ? "year" : "month" };
  }
  return null;
}

/** Keys Atlas writes into provider custom data / notes at checkout. */
export const META = {
  userId: "atlas_user_id",
  planId: "atlas_plan_id",
  interval: "atlas_interval",
} as const;
