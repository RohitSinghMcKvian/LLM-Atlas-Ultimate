import {
  hmacSha256Hex,
  safeEqual,
  type BillingEvent,
  type BillingProvider,
  type CheckoutRequest,
  type CheckoutSession,
  type SubscriptionStatus,
} from "../provider";
import { META, planForPriceId, priceIdFor } from "./price-map";

/**
 * Razorpay Subscriptions for Indian customers (INR, cards and UPI AutoPay
 * under RBI e-mandates).
 *
 *   Checkout   POST /v1/subscriptions { plan_id, total_count, notes } with
 *              basic auth key_id:key_secret. The response's `short_url` is a
 *              hosted page where the customer authorises the mandate.
 *   Webhooks   `X-Razorpay-Signature` = hex HMAC-SHA256 of the raw body with
 *              the webhook secret. `X-Razorpay-Event-Id` identifies the event
 *              for de-duplication; when absent, a hash of the body stands in.
 *   Portal     Razorpay has no hosted self-service portal; cancellation goes
 *              through Atlas's own account page (Phase 2).
 *
 * Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, and
 * ATLAS_RAZORPAY_PLAN_<PLAN>_<MONTH|YEAR> (see price-map.ts).
 *
 * Docs: razorpay.com/docs/webhooks/subscriptions, /docs/api/payments/subscriptions
 */

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

interface RazorpaySubscription {
  id: string;
  plan_id?: string;
  customer_id?: string | null;
  status: string;
  current_start?: number | null;
  current_end?: number | null;
  notes?: Record<string, unknown> | unknown[] | null;
  has_scheduled_changes?: boolean;
}

interface RazorpayEvent {
  event: string;
  created_at: number;
  payload?: { subscription?: { entity?: RazorpaySubscription } };
}

/**
 * Razorpay status → Atlas status.
 *
 * `pending` is a failed renewal Razorpay is still retrying, so it maps to
 * past_due (access kept). `halted` means retries are exhausted: access ends.
 * `authenticated` is a mandate approved but not yet charged.
 */
const STATUS: Record<string, SubscriptionStatus> = {
  created: "incomplete",
  authenticated: "incomplete",
  active: "active",
  pending: "past_due",
  halted: "canceled",
  cancelled: "canceled",
  completed: "canceled",
  expired: "canceled",
  paused: "paused",
};

/** Plans run for at most this many billing cycles; Razorpay requires a count. */
const TOTAL_COUNT = { month: 120, year: 10 } as const;

const iso = (unix?: number | null) => (unix ? new Date(unix * 1000).toISOString() : undefined);

export function createRazorpayProvider(cfg: RazorpayConfig): BillingProvider {
  const doFetch = cfg.fetch ?? fetch;
  const env = cfg.env ?? process.env;
  const auth = `Basic ${btoa(`${cfg.keyId}:${cfg.keySecret}`)}`;

  return {
    id: "razorpay",
    currencies: ["INR"],

    async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
      const planId = priceIdFor("razorpay", req.planId, req.interval, env);
      if (!planId) throw new Error(`No Razorpay plan configured for ${req.planId}/${req.interval}`);
      const res = await doFetch("https://api.razorpay.com/v1/subscriptions", {
        method: "POST",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          plan_id: planId,
          total_count: TOTAL_COUNT[req.interval],
          customer_notify: 1,
          notes: { [META.userId]: req.userId, [META.planId]: req.planId, [META.interval]: req.interval },
        }),
      });
      if (!res.ok) throw new Error(`Razorpay subscription create failed with ${res.status}`);
      const sub = (await res.json()) as { id: string; short_url?: string | null };
      if (!sub.short_url) throw new Error("Razorpay returned no checkout URL");
      return { url: sub.short_url, providerRef: sub.id };
    },

    async verifyWebhook(rawBody: string, headers: Headers): Promise<boolean> {
      const given = headers.get("x-razorpay-signature")?.trim().toLowerCase();
      if (!given) return false;
      return safeEqual(given, await hmacSha256Hex(cfg.webhookSecret, rawBody));
    },

    parseWebhook(rawBody: string, headers?: Headers): BillingEvent[] {
      // The event id travels in a header. A body hash is the fallback so a
      // redelivery of identical bytes still dedupes.
      const ev = JSON.parse(rawBody) as RazorpayEvent;
      const headerId = headers?.get("x-razorpay-event-id")?.trim();
      const base = {
        eventId: headerId || `body_${simpleHash(rawBody)}`,
        type: ev.event,
        occurredAt: new Date((ev.created_at ?? 0) * 1000).toISOString(),
      };
      const s = ev.payload?.subscription?.entity;
      if (!ev.event?.startsWith("subscription.") || !s?.id) return [{ kind: "ignored", ...base }];

      const notes = (s.notes && !Array.isArray(s.notes) ? s.notes : {}) as Record<string, unknown>;
      const fromPlan = planForPriceId("razorpay", s.plan_id ?? "", env);
      const userId = typeof notes[META.userId] === "string" ? (notes[META.userId] as string) : "";
      const planId =
        fromPlan?.planId ?? (typeof notes[META.planId] === "string" ? (notes[META.planId] as string) : "");
      const status = STATUS[s.status];
      if (!userId || !planId || !status) return [{ kind: "ignored", ...base }];

      return [
        {
          kind: "subscription",
          ...base,
          state: {
            provider: "razorpay",
            providerSubscriptionId: s.id,
            providerCustomerId: s.customer_id ?? undefined,
            userId,
            planId,
            interval: fromPlan?.interval ?? (notes[META.interval] === "year" ? "year" : "month"),
            currency: "INR",
            status,
            currentPeriodStart: iso(s.current_start),
            currentPeriodEnd: iso(s.current_end),
            cancelAtPeriodEnd: false,
            mandateStatus: s.status,
          },
        },
      ];
    },
  };
}

/** FNV-1a, hex. Only for a stable fallback id, never for security. */
function simpleHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + s.length.toString(16);
}

/** Build from env, or null when Razorpay isn't configured. */
export function razorpayFromEnv(env: Record<string, string | undefined> = process.env): BillingProvider | null {
  const keyId = env.RAZORPAY_KEY_ID?.trim();
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!keyId || !keySecret || !webhookSecret) return null;
  return createRazorpayProvider({ keyId, keySecret, webhookSecret, env });
}
