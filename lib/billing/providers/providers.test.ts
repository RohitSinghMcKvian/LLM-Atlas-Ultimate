import { describe, expect, it, vi } from "vitest";
import { hmacSha256Hex } from "../provider";
import { createMemoryStore, handleWebhook } from "../subscriptions";
import { createPaddleProvider, parsePaddleSignature } from "./paddle";
import { createRazorpayProvider } from "./razorpay";
import { planForPriceId, priceIdFor } from "./price-map";
import { billingProvider } from "./index";

const ENV = {
  ATLAS_PADDLE_PRICE_PRO_MONTH: "pri_pro_m",
  ATLAS_PADDLE_PRICE_PRO_YEAR: "pri_pro_y",
  ATLAS_RAZORPAY_PLAN_STARTER_MONTH: "plan_starter_m",
};

describe("price map", () => {
  it("maps plan and interval to provider ids and back", () => {
    expect(priceIdFor("paddle", "pro", "year", ENV)).toBe("pri_pro_y");
    expect(priceIdFor("paddle", "max", "month", ENV)).toBeNull();
    expect(planForPriceId("paddle", "pri_pro_m", ENV)).toEqual({ planId: "pro", interval: "month" });
    expect(planForPriceId("razorpay", "plan_starter_m", ENV)).toEqual({ planId: "starter", interval: "month" });
    expect(planForPriceId("razorpay", "pri_pro_m", ENV)).toBeNull();
  });
});

// ── Paddle ──────────────────────────────────────────────────────────────────

const PADDLE_SECRET = "pdl_ntfset_secret";
const NOW = Date.parse("2026-12-07T12:00:00Z");

function paddle(fetchImpl?: typeof fetch) {
  return createPaddleProvider({
    apiKey: "pdl_key",
    webhookSecret: PADDLE_SECRET,
    sandbox: true,
    env: ENV,
    fetch: fetchImpl,
    now: () => NOW,
  });
}

const paddleEvent = (over: Record<string, unknown> = {}) => ({
  event_id: "evt_01",
  event_type: "subscription.activated",
  occurred_at: "2026-12-07T11:59:00Z",
  notification_id: "ntf_01",
  data: {
    id: "sub_01",
    status: "active",
    customer_id: "ctm_01",
    currency_code: "USD",
    billing_cycle: { interval: "month", frequency: 1 },
    current_billing_period: { starts_at: "2026-12-07T00:00:00Z", ends_at: "2027-01-07T00:00:00Z" },
    scheduled_change: null,
    items: [{ price: { id: "pri_pro_m" } }],
    custom_data: { atlas_user_id: "u1", atlas_plan_id: "pro", atlas_interval: "month" },
    ...over,
  },
});

async function signPaddle(raw: string, ts = Math.floor(NOW / 1000)) {
  const h1 = await hmacSha256Hex(PADDLE_SECRET, `${ts}:${raw}`);
  return new Headers({ "paddle-signature": `ts=${ts};h1=${h1}` });
}

describe("Paddle", () => {
  it("parses the signature header, including several h1 values", () => {
    expect(parsePaddleSignature("ts=1;h1=AB;h1=cd")).toEqual({ ts: "1", h1: ["ab", "cd"] });
    expect(parsePaddleSignature("h1=ab")).toBeNull();
  });

  it("verifies ts:body with the destination secret", async () => {
    const raw = JSON.stringify(paddleEvent());
    expect(await paddle().verifyWebhook(raw, await signPaddle(raw))).toBe(true);
    expect(await paddle().verifyWebhook(raw + " ", await signPaddle(raw))).toBe(false);
  });

  it("rejects a signature outside the timestamp tolerance", async () => {
    const raw = JSON.stringify(paddleEvent());
    const old = Math.floor(NOW / 1000) - 3600;
    expect(await paddle().verifyWebhook(raw, await signPaddle(raw, old))).toBe(false);
  });

  it("normalises a subscription event", () => {
    const [e] = paddle().parseWebhook(JSON.stringify(paddleEvent({ scheduled_change: { action: "cancel" } })));
    expect(e.kind).toBe("subscription");
    if (e.kind !== "subscription") return;
    expect(e.state).toMatchObject({
      provider: "paddle",
      providerSubscriptionId: "sub_01",
      providerCustomerId: "ctm_01",
      userId: "u1",
      planId: "pro",
      interval: "month",
      currency: "USD",
      status: "active",
      currentPeriodEnd: "2027-01-07T00:00:00Z",
      cancelAtPeriodEnd: true,
    });
  });

  it("ignores events it cannot attribute or does not handle", () => {
    expect(paddle().parseWebhook(JSON.stringify(paddleEvent({ custom_data: null })))[0].kind).toBe("ignored");
    const tx = { ...paddleEvent(), event_type: "transaction.completed" };
    expect(paddle().parseWebhook(JSON.stringify(tx))[0].kind).toBe("ignored");
  });

  it("creates a checkout transaction with Atlas ids in custom_data", async () => {
    const f = vi.fn(async () =>
      Response.json({ data: { id: "txn_1", checkout: { url: "https://pay.example/checkout?_ptxn=txn_1" } } }),
    );
    const s = await paddle(f as unknown as typeof fetch).createCheckout({
      userId: "u1",
      email: null,
      planId: "pro",
      interval: "year",
      currency: "USD",
      returnUrl: "https://atlas.example/account",
    });
    expect(s).toEqual({ url: "https://pay.example/checkout?_ptxn=txn_1", providerRef: "txn_1" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://sandbox-api.paddle.com/transactions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer pdl_key");
    const body = JSON.parse(init.body as string);
    expect(body.items).toEqual([{ price_id: "pri_pro_y", quantity: 1 }]);
    expect(body.custom_data.atlas_user_id).toBe("u1");
  });

  it("refuses checkout for a plan with no configured price", async () => {
    await expect(
      paddle().createCheckout({ userId: "u", email: null, planId: "max", interval: "month", currency: "USD", returnUrl: "x" }),
    ).rejects.toThrow(/No Paddle price/);
  });

  it("runs end to end through handleWebhook", async () => {
    const store = createMemoryStore();
    const raw = JSON.stringify(paddleEvent());
    const r = await handleWebhook(paddle(), store, raw, await signPaddle(raw));
    expect(r).toEqual({ ok: true, applied: 1, duplicates: 0, stale: 0 });
    expect((await store.subscriptionsFor("u1"))[0].planId).toBe("pro");
  });
});

// ── Razorpay ────────────────────────────────────────────────────────────────

const RZP_SECRET = "rzp_whsec";

function razorpay(fetchImpl?: typeof fetch) {
  return createRazorpayProvider({ keyId: "rzp_test_k", keySecret: "s3cret", webhookSecret: RZP_SECRET, env: ENV, fetch: fetchImpl });
}

const rzpEvent = (status = "active", event = "subscription.charged") => ({
  entity: "event",
  account_id: "acc_1",
  event,
  contains: ["subscription", "payment"],
  payload: {
    subscription: {
      entity: {
        id: "sub_R1",
        entity: "subscription",
        plan_id: "plan_starter_m",
        customer_id: "cust_1",
        status,
        current_start: 1765065600,
        current_end: 1767744000,
        notes: { atlas_user_id: "u2", atlas_plan_id: "starter", atlas_interval: "month" },
      },
    },
  },
  created_at: 1765098000,
});

async function signRzp(raw: string, eventId?: string) {
  const h = new Headers({ "x-razorpay-signature": await hmacSha256Hex(RZP_SECRET, raw) });
  if (eventId) h.set("x-razorpay-event-id", eventId);
  return h;
}

describe("Razorpay", () => {
  it("verifies the hex HMAC of the raw body", async () => {
    const raw = JSON.stringify(rzpEvent());
    expect(await razorpay().verifyWebhook(raw, await signRzp(raw))).toBe(true);
    expect(await razorpay().verifyWebhook(raw, new Headers({ "x-razorpay-signature": "00" }))).toBe(false);
  });

  it("maps statuses, keeping access while a renewal is retried", () => {
    const status = (s: string) => {
      const [e] = razorpay().parseWebhook(JSON.stringify(rzpEvent(s)));
      return e.kind === "subscription" ? e.state.status : "ignored";
    };
    expect(status("active")).toBe("active");
    expect(status("pending")).toBe("past_due");
    expect(status("halted")).toBe("canceled");
    expect(status("cancelled")).toBe("canceled");
    expect(status("authenticated")).toBe("incomplete");
    expect(status("weird")).toBe("ignored");
  });

  it("normalises periods from unix seconds and records the mandate status", () => {
    const [e] = razorpay().parseWebhook(JSON.stringify(rzpEvent()));
    if (e.kind !== "subscription") throw new Error("expected subscription");
    expect(e.state).toMatchObject({
      provider: "razorpay",
      userId: "u2",
      planId: "starter",
      currency: "INR",
      currentPeriodStart: new Date(1765065600 * 1000).toISOString(),
      mandateStatus: "active",
    });
    expect(e.occurredAt).toBe(new Date(1765098000 * 1000).toISOString());
  });

  it("uses the event id header for de-duplication, else a body hash", async () => {
    const raw = JSON.stringify(rzpEvent());
    expect(razorpay().parseWebhook(raw, await signRzp(raw, "evt_rzp_1"))[0].eventId).toBe("evt_rzp_1");
    const a = razorpay().parseWebhook(raw)[0].eventId;
    expect(a).toMatch(/^body_/);
    expect(razorpay().parseWebhook(raw)[0].eventId).toBe(a);

    const store = createMemoryStore();
    await handleWebhook(razorpay(), store, raw, await signRzp(raw, "evt_rzp_1"));
    const again = await handleWebhook(razorpay(), store, raw, await signRzp(raw, "evt_rzp_1"));
    expect(again).toEqual({ ok: true, applied: 0, duplicates: 1, stale: 0 });
  });

  it("creates a subscription with basic auth and returns its hosted link", async () => {
    const f = vi.fn(async () => Response.json({ id: "sub_new", short_url: "https://rzp.io/i/abc" }));
    const s = await razorpay(f as unknown as typeof fetch).createCheckout({
      userId: "u2",
      email: null,
      planId: "starter",
      interval: "month",
      currency: "INR",
      returnUrl: "x",
    });
    expect(s).toEqual({ url: "https://rzp.io/i/abc", providerRef: "sub_new" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.razorpay.com/v1/subscriptions");
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa("rzp_test_k:s3cret")}`);
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ plan_id: "plan_starter_m", total_count: 120, notes: { atlas_user_id: "u2" } });
  });
});

describe("billingProvider", () => {
  it("builds only configured providers", () => {
    expect(billingProvider("paddle", {})).toBeNull();
    expect(billingProvider("paddle", { PADDLE_API_KEY: "k", PADDLE_WEBHOOK_SECRET: "s" })?.id).toBe("paddle");
    expect(billingProvider("razorpay", { RAZORPAY_KEY_ID: "a", RAZORPAY_KEY_SECRET: "b" })).toBeNull();
    expect(
      billingProvider("razorpay", { RAZORPAY_KEY_ID: "a", RAZORPAY_KEY_SECRET: "b", RAZORPAY_WEBHOOK_SECRET: "c" })?.id,
    ).toBe("razorpay");
    expect(billingProvider("fake", {})).toBeNull();
    expect(billingProvider("stripe", {})).toBeNull();
  });
});
