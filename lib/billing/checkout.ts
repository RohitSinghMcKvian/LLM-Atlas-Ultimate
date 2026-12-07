import { getPlan, pricesConfirmed } from "./plans";
import {
  grantsAccess,
  providerForCurrency,
  type BillingInterval,
  type BillingProvider,
  type Currency,
  type ProviderId,
} from "./provider";
import type { BillingStore } from "./subscriptions";

/**
 * Starting a paid subscription: POST /api/v1/billing/checkout.
 *
 * The route is a thin shell around `startCheckout` so the rules can be tested
 * without Next or a real provider. The customer is sent to the provider's
 * hosted checkout; the subscription itself only exists once the provider's
 * webhook says so, never because this call succeeded.
 */

/**
 * Checkout is live only when the deployment turns it on AND the owner has
 * signed off the prices, so placeholder prices can never be charged.
 */
export function checkoutEnabled(
  raw: string | undefined = process.env.ATLAS_BILLING_CHECKOUT,
  confirmed: boolean = pricesConfirmed,
): boolean {
  const v = raw?.trim().toLowerCase();
  return confirmed && (v === "1" || v === "true" || v === "on" || v === "yes");
}

export interface CheckoutInput {
  planId?: unknown;
  interval?: unknown;
  currency?: unknown;
}

export interface CheckoutDeps {
  enabled: boolean;
  user: { id: string; email: string | null } | null;
  store: BillingStore | null;
  providerFor: (currency: Currency) => Promise<{ id: ProviderId; provider: BillingProvider } | null>;
  /** Absolute origin for the return URL, e.g. https://atlas.example. */
  origin: string;
}

export type CheckoutResult =
  | { ok: true; url: string; provider: ProviderId }
  | { ok: false; status: number; code: string; error: string };

const fail = (status: number, code: string, error: string): CheckoutResult => ({ ok: false, status, code, error });

export async function startCheckout(input: CheckoutInput, deps: CheckoutDeps): Promise<CheckoutResult> {
  if (!deps.enabled) return fail(404, "checkout_disabled", "Paid plans aren't open yet.");
  if (!deps.user) return fail(401, "auth_required", "Sign in to choose a plan.");

  const plan = typeof input.planId === "string" ? getPlan(input.planId) : undefined;
  if (!plan) return fail(400, "unknown_plan", "Unknown plan.");
  const interval: BillingInterval | null = input.interval === "month" || input.interval === "year" ? input.interval : null;
  if (!interval) return fail(400, "bad_interval", "interval must be month or year.");
  const currency: Currency | null = input.currency === "INR" || input.currency === "USD" ? input.currency : null;
  if (!currency) return fail(400, "bad_currency", "currency must be INR or USD.");
  if (plan.prices[currency].monthly === 0) return fail(400, "free_plan", "The Free plan needs no checkout.");

  if (!deps.store) return fail(503, "billing_unconfigured", "Billing isn't set up on this deployment.");
  // One subscription at a time. Changing plan or card goes through the
  // provider's portal, which prorates; a second checkout would double-bill.
  const subs = await deps.store.subscriptionsFor(deps.user.id);
  if (subs.some((s) => grantsAccess(s.status))) {
    return fail(409, "already_subscribed", "You already have a subscription. Manage it from your account page.");
  }

  const chosen = await deps.providerFor(currency);
  if (!chosen) return fail(503, "billing_unconfigured", `Payments in ${currency} aren't available yet.`);

  try {
    const session = await chosen.provider.createCheckout({
      userId: deps.user.id,
      email: deps.user.email,
      planId: plan.id,
      interval,
      currency,
      returnUrl: `${deps.origin}/account?checkout=success`,
    });
    return { ok: true, url: session.url, provider: chosen.id };
  } catch {
    // Provider errors can carry request ids and config detail; none of it is
    // the customer's business.
    return fail(502, "provider_error", "The payment provider couldn't start checkout. Try again shortly.");
  }
}

/** Default provider lookup: currency routing from env, then that provider's credentials. */
export async function providerFromEnv(currency: Currency): Promise<{ id: ProviderId; provider: BillingProvider } | null> {
  const id = providerForCurrency(currency);
  if (!id) return null;
  const { billingProvider } = await import("./providers");
  const provider = billingProvider(id);
  return provider ? { id, provider } : null;
}
