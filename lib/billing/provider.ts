/**
 * The billing provider seam.
 *
 * Atlas sells through two providers at once: Razorpay for Indian customers
 * (INR, UPI AutoPay and card e-mandates) and a merchant of record for everyone
 * else (it handles foreign VAT and sales tax). Everything outside
 * `lib/billing/providers/*` talks to this interface only, so checkout, the
 * webhook route and the account page never branch on which provider a
 * customer happens to use.
 *
 * Webhooks are normalised into `BillingEvent`s here; `subscriptions.ts`
 * applies them to the database idempotently and in event-time order.
 */

export type ProviderId = "razorpay" | "paddle" | "dodo" | "polar" | "fake";
export type Currency = "INR" | "USD";
export type BillingInterval = "month" | "year";

export type SubscriptionStatus = "incomplete" | "trialing" | "active" | "past_due" | "paused" | "canceled";

export interface CheckoutRequest {
  userId: string;
  email: string | null;
  planId: string;
  interval: BillingInterval;
  currency: Currency;
  /** Absolute URL the provider sends the customer back to. */
  returnUrl: string;
}

export interface CheckoutSession {
  /** Hosted checkout page to redirect the customer to. */
  url: string;
  /** Provider-side id, for support and reconciliation. */
  providerRef?: string;
}

/** The provider's view of one subscription, normalised. */
export interface SubscriptionState {
  provider: ProviderId;
  providerSubscriptionId: string;
  providerCustomerId?: string;
  /** Atlas user id, carried through checkout metadata. */
  userId: string;
  planId: string;
  interval: BillingInterval;
  currency: Currency;
  status: SubscriptionStatus;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  cancelAtPeriodEnd: boolean;
  /** RBI e-mandate status (Razorpay only). */
  mandateStatus?: string;
}

export type BillingEvent =
  | { kind: "subscription"; eventId: string; type: string; occurredAt: string; state: SubscriptionState }
  | { kind: "ignored"; eventId: string; type: string; occurredAt: string };

export interface BillingProvider {
  id: ProviderId;
  /** Currencies this provider takes payment in. */
  currencies: readonly Currency[];
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  /** Hosted self-service page (update card, cancel), when the provider has one. */
  portalUrl?(providerCustomerId: string): Promise<string | null>;
  /**
   * Check the webhook signature over the exact raw body. Must be constant-time
   * and must run before the body is parsed or trusted in any way.
   */
  verifyWebhook(rawBody: string, headers: Headers): Promise<boolean>;
  /**
   * Parse a verified body into normalised events. `headers` is passed for
   * providers that carry the event id in a header (Razorpay).
   */
  parseWebhook(rawBody: string, headers?: Headers): BillingEvent[];
}

/** Statuses that grant the paid plan. `past_due` keeps access during dunning. */
export function grantsAccess(status: SubscriptionStatus): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

export interface ProviderRouting {
  /** Provider for INR prices (Indian customers). */
  inr?: ProviderId;
  /** Provider for every other currency (the merchant of record). */
  intl?: ProviderId;
}

function parseProvider(raw: string | undefined): ProviderId | undefined {
  const v = raw?.trim().toLowerCase();
  return v === "razorpay" || v === "paddle" || v === "dodo" || v === "polar" || v === "fake" ? v : undefined;
}

/** Read the routing from env: ATLAS_BILLING_INR_PROVIDER / ATLAS_BILLING_INTL_PROVIDER. */
export function routingFromEnv(env: Record<string, string | undefined> = process.env): ProviderRouting {
  return {
    inr: parseProvider(env.ATLAS_BILLING_INR_PROVIDER),
    intl: parseProvider(env.ATLAS_BILLING_INTL_PROVIDER),
  };
}

/** Which provider takes a checkout in this currency, or null when none is configured. */
export function providerForCurrency(currency: Currency, routing: ProviderRouting = routingFromEnv()): ProviderId | null {
  if (currency === "INR") return routing.inr ?? null;
  return routing.intl ?? null;
}

/** Constant-time string comparison for signatures. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Hex HMAC-SHA256, via Web Crypto so it runs in any runtime. */
export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
