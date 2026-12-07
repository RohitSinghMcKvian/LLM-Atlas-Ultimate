import {
  hmacSha256Hex,
  safeEqual,
  type BillingEvent,
  type BillingProvider,
  type CheckoutRequest,
  type CheckoutSession,
  type Currency,
  type SubscriptionState,
} from "../provider";

/**
 * A provider that never touches money. Used by unit tests now and by the
 * browser end-to-end suite later, so the whole checkout → webhook →
 * entitlement path can run with no provider account.
 *
 * Its webhooks are JSON `{ id, type, occurredAt, subscription? }` signed with
 * hex HMAC-SHA256 in `x-fake-signature`, the same shape most real providers use.
 */

export interface FakeWebhookBody {
  id: string;
  type: string;
  occurredAt: string;
  subscription?: Omit<SubscriptionState, "provider">;
}

export const FAKE_SIGNATURE_HEADER = "x-fake-signature";

export function createFakeProvider(opts: { secret: string; baseUrl?: string; currencies?: Currency[] }): BillingProvider {
  const base = opts.baseUrl ?? "https://billing.fake.invalid";
  return {
    id: "fake",
    currencies: opts.currencies ?? ["INR", "USD"],

    async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
      const ref = `fake_chk_${crypto.randomUUID()}`;
      const q = new URLSearchParams({
        ref,
        user: req.userId,
        plan: req.planId,
        interval: req.interval,
        currency: req.currency,
        return: req.returnUrl,
      });
      return { url: `${base}/checkout?${q}`, providerRef: ref };
    },

    async portalUrl(customerId: string) {
      return `${base}/portal/${encodeURIComponent(customerId)}`;
    },

    async verifyWebhook(rawBody: string, headers: Headers): Promise<boolean> {
      const given = headers.get(FAKE_SIGNATURE_HEADER)?.trim().toLowerCase();
      if (!given) return false;
      return safeEqual(given, await hmacSha256Hex(opts.secret, rawBody));
    },

    parseWebhook(rawBody: string): BillingEvent[] {
      const body = JSON.parse(rawBody) as FakeWebhookBody;
      if (body.subscription) {
        return [
          {
            kind: "subscription",
            eventId: body.id,
            type: body.type,
            occurredAt: body.occurredAt,
            state: { ...body.subscription, provider: "fake" },
          },
        ];
      }
      return [{ kind: "ignored", eventId: body.id, type: body.type, occurredAt: body.occurredAt }];
    },
  };
}

/** Build a signed fake webhook, for tests. */
export async function signFakeWebhook(secret: string, body: FakeWebhookBody): Promise<{ raw: string; headers: Headers }> {
  const raw = JSON.stringify(body);
  const headers = new Headers({ [FAKE_SIGNATURE_HEADER]: await hmacSha256Hex(secret, raw) });
  return { raw, headers };
}
