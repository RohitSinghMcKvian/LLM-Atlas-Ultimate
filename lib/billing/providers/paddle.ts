import {
  hmacSha256Hex,
  safeEqual,
  type BillingEvent,
  type BillingInterval,
  type BillingProvider,
  type CheckoutRequest,
  type CheckoutSession,
  type SubscriptionStatus,
} from "../provider";
import { META, planForPriceId, priceIdFor } from "./price-map";

/**
 * Paddle Billing (merchant of record) for every non-INR customer.
 *
 *   Checkout   POST /transactions with the plan's price id and Atlas ids in
 *              `custom_data`; the hosted checkout is `data.checkout.url`.
 *              Requires a default payment link set in the Paddle dashboard.
 *   Portal     POST /customers/{id}/portal-sessions → data.urls.general.overview
 *   Webhooks   `Paddle-Signature: ts=<unix>;h1=<hex>`; h1 is HMAC-SHA256 of
 *              `${ts}:${rawBody}` with the destination's secret. There may be
 *              several h1 values during secret rotation; any match passes.
 *
 * Env: PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, PADDLE_ENV=sandbox|live,
 * and ATLAS_PADDLE_PRICE_<PLAN>_<MONTH|YEAR> (see price-map.ts).
 *
 * Docs: developer.paddle.com/webhooks/signature-verification,
 * /build/transactions/create-transaction, /build/customers/integrate-customer-portal
 */

export interface PaddleConfig {
  apiKey: string;
  webhookSecret: string;
  sandbox: boolean;
  /** Seconds a signature's timestamp may differ from now. */
  toleranceSeconds?: number;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
}

interface PaddleSubscription {
  id: string;
  status: string;
  customer_id?: string;
  currency_code?: string;
  billing_cycle?: { interval?: string; frequency?: number };
  current_billing_period?: { starts_at?: string; ends_at?: string } | null;
  scheduled_change?: { action?: string; effective_at?: string } | null;
  items?: { price?: { id?: string } }[];
  custom_data?: Record<string, unknown> | null;
}

interface PaddleEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  data: PaddleSubscription;
}

const STATUS: Record<string, SubscriptionStatus> = {
  active: "active",
  trialing: "trialing",
  past_due: "past_due",
  paused: "paused",
  canceled: "canceled",
};

/** Parse `ts=...;h1=...;h1=...`. */
export function parsePaddleSignature(header: string): { ts: string; h1: string[] } | null {
  let ts = "";
  const h1: string[] = [];
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    const v = rest.join("=");
    if (k === "ts") ts = v;
    else if (k === "h1" && v) h1.push(v.toLowerCase());
  }
  return ts && h1.length > 0 ? { ts, h1 } : null;
}

export function createPaddleProvider(cfg: PaddleConfig): BillingProvider {
  const base = cfg.sandbox ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  const doFetch = cfg.fetch ?? fetch;
  const env = cfg.env ?? process.env;
  const tolerance = cfg.toleranceSeconds ?? 300;
  const now = cfg.now ?? Date.now;

  async function api<T>(path: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Paddle ${path} failed with ${res.status}`);
    return (await res.json()) as T;
  }

  return {
    id: "paddle",
    currencies: ["USD"],

    async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
      const priceId = priceIdFor("paddle", req.planId, req.interval, env);
      if (!priceId) throw new Error(`No Paddle price configured for ${req.planId}/${req.interval}`);
      const out = await api<{ data: { id: string; checkout?: { url?: string | null } } }>("/transactions", {
        items: [{ price_id: priceId, quantity: 1 }],
        custom_data: { [META.userId]: req.userId, [META.planId]: req.planId, [META.interval]: req.interval },
        // Paddle collects the email at checkout; passing it pre-fills nothing
        // here because that needs a customer id, which first-time buyers lack.
      });
      const url = out.data.checkout?.url;
      if (!url) throw new Error("Paddle returned no checkout URL; set a default payment link in the dashboard");
      return { url, providerRef: out.data.id };
    },

    async portalUrl(customerId: string) {
      const out = await api<{ data: { urls?: { general?: { overview?: string } } } }>(
        `/customers/${encodeURIComponent(customerId)}/portal-sessions`,
      );
      return out.data.urls?.general?.overview ?? null;
    },

    async verifyWebhook(rawBody: string, headers: Headers): Promise<boolean> {
      const parsed = parsePaddleSignature(headers.get("paddle-signature") ?? "");
      if (!parsed) return false;
      const ts = Number(parsed.ts);
      if (!Number.isFinite(ts) || Math.abs(now() / 1000 - ts) > tolerance) return false;
      const expected = await hmacSha256Hex(cfg.webhookSecret, `${parsed.ts}:${rawBody}`);
      return parsed.h1.some((h) => safeEqual(h, expected));
    },

    parseWebhook(rawBody: string): BillingEvent[] {
      const ev = JSON.parse(rawBody) as PaddleEvent;
      const base = { eventId: ev.event_id, type: ev.event_type, occurredAt: ev.occurred_at };
      if (!ev.event_type?.startsWith("subscription.") || !ev.data?.id) return [{ kind: "ignored", ...base }];

      const d = ev.data;
      const custom = (d.custom_data ?? {}) as Record<string, unknown>;
      const priceId = d.items?.[0]?.price?.id ?? "";
      const fromPrice = planForPriceId("paddle", priceId, env);
      const userId = typeof custom[META.userId] === "string" ? (custom[META.userId] as string) : "";
      const planId =
        fromPrice?.planId ?? (typeof custom[META.planId] === "string" ? (custom[META.planId] as string) : "");
      const status = STATUS[d.status];
      // Without an Atlas user or a known plan the event cannot be attributed.
      // Recorded as ignored (so it is not retried forever) rather than guessed.
      if (!userId || !planId || !status) return [{ kind: "ignored", ...base }];

      const interval: BillingInterval =
        fromPrice?.interval ?? (d.billing_cycle?.interval === "year" ? "year" : "month");
      return [
        {
          kind: "subscription",
          ...base,
          state: {
            provider: "paddle",
            providerSubscriptionId: d.id,
            providerCustomerId: d.customer_id,
            userId,
            planId,
            interval,
            currency: "USD",
            status,
            currentPeriodStart: d.current_billing_period?.starts_at,
            currentPeriodEnd: d.current_billing_period?.ends_at,
            cancelAtPeriodEnd: d.scheduled_change?.action === "cancel",
          },
        },
      ];
    },
  };
}

/** Build from env, or null when Paddle isn't configured. */
export function paddleFromEnv(env: Record<string, string | undefined> = process.env): BillingProvider | null {
  const apiKey = env.PADDLE_API_KEY?.trim();
  const webhookSecret = env.PADDLE_WEBHOOK_SECRET?.trim();
  if (!apiKey || !webhookSecret) return null;
  return createPaddleProvider({ apiKey, webhookSecret, sandbox: env.PADDLE_ENV?.trim() !== "live", env });
}
