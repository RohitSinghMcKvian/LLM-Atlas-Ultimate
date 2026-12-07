import { describe, expect, it } from "vitest";
import { createFakeProvider, signFakeWebhook, type FakeWebhookBody } from "./providers/fake";
import { createMemoryStore, handleWebhook, resolvePlan, type StoredSubscription } from "./subscriptions";
import { hmacSha256Hex, providerForCurrency, routingFromEnv, safeEqual } from "./provider";

const SECRET = "whsec_test";
const provider = createFakeProvider({ secret: SECRET });

const sub = (over: Partial<NonNullable<FakeWebhookBody["subscription"]>> = {}) => ({
  providerSubscriptionId: "sub_1",
  providerCustomerId: "cus_1",
  userId: "u1",
  planId: "pro",
  interval: "month" as const,
  currency: "INR" as const,
  status: "active" as const,
  currentPeriodStart: "2026-12-01T00:00:00Z",
  currentPeriodEnd: "2027-01-01T00:00:00Z",
  cancelAtPeriodEnd: false,
  ...over,
});

async function deliver(store: ReturnType<typeof createMemoryStore>, body: FakeWebhookBody) {
  const { raw, headers } = await signFakeWebhook(SECRET, body);
  return handleWebhook(provider, store, raw, headers);
}

describe("handleWebhook", () => {
  it("rejects a bad signature before parsing", async () => {
    const store = createMemoryStore();
    const r = await handleWebhook(provider, store, "{not json", new Headers({ "x-fake-signature": "00" }));
    expect(r).toEqual({ ok: false, status: 401, error: "invalid signature" });
    expect(store.events.size).toBe(0);
  });

  it("rejects a body signed with another secret", async () => {
    const store = createMemoryStore();
    const { raw, headers } = await signFakeWebhook("other", { id: "e", type: "t", occurredAt: "2026-12-01T00:00:00Z" });
    expect((await handleWebhook(provider, store, raw, headers)).ok).toBe(false);
  });

  it("applies a subscription event and ignores a redelivery", async () => {
    const store = createMemoryStore();
    const body = { id: "evt_1", type: "subscription.activated", occurredAt: "2026-12-01T00:00:00Z", subscription: sub() };
    expect(await deliver(store, body)).toEqual({ ok: true, applied: 1, duplicates: 0, stale: 0 });
    expect(await deliver(store, body)).toEqual({ ok: true, applied: 0, duplicates: 1, stale: 0 });
    const [s] = await store.subscriptionsFor("u1");
    expect(s.provider).toBe("fake");
    expect(s.status).toBe("active");
  });

  it("does not let an older event overwrite a newer state", async () => {
    const store = createMemoryStore();
    await deliver(store, {
      id: "evt_new",
      type: "subscription.cancelled",
      occurredAt: "2026-12-05T00:00:00Z",
      subscription: sub({ status: "canceled" }),
    });
    const r = await deliver(store, {
      id: "evt_old",
      type: "subscription.activated",
      occurredAt: "2026-12-01T00:00:00Z",
      subscription: sub({ status: "active" }),
    });
    expect(r).toEqual({ ok: true, applied: 0, duplicates: 0, stale: 1 });
    expect((await store.subscriptionsFor("u1"))[0].status).toBe("canceled");
  });

  it("records events it does not act on", async () => {
    const store = createMemoryStore();
    const r = await deliver(store, { id: "evt_x", type: "payment.captured", occurredAt: "2026-12-01T00:00:00Z" });
    expect(r).toEqual({ ok: true, applied: 0, duplicates: 0, stale: 0 });
    expect(store.events.get("fake|evt_x")?.processed).toBe(true);
  });

  it("400s an unparseable body with a valid signature", async () => {
    const store = createMemoryStore();
    const raw = "{oops";
    const headers = new Headers({ "x-fake-signature": await hmacSha256Hex(SECRET, raw) });
    expect(await handleWebhook(provider, store, raw, headers)).toEqual({ ok: false, status: 400, error: "unparseable body" });
  });
});

describe("resolvePlan", () => {
  const rank = (id: string) => ({ free: 0, starter: 1, pro: 2, max: 3 })[id] ?? -1;
  const now = Date.parse("2026-12-10T00:00:00Z");
  const stored = (over: Partial<StoredSubscription> = {}): StoredSubscription => ({
    ...sub(),
    provider: "fake",
    providerUpdatedAt: "2026-12-01T00:00:00Z",
    ...over,
  });

  it("defaults to free", () => {
    expect(resolvePlan([], [], rank, "free", now)).toEqual({ planId: "free", source: "default" });
  });

  it("uses an active or past-due subscription", () => {
    expect(resolvePlan([stored()], [], rank, "free", now).planId).toBe("pro");
    expect(resolvePlan([stored({ status: "past_due" })], [], rank, "free", now).planId).toBe("pro");
    expect(resolvePlan([stored({ status: "incomplete" })], [], rank, "free", now).planId).toBe("free");
  });

  it("keeps a canceled plan until the paid period ends", () => {
    expect(resolvePlan([stored({ status: "canceled" })], [], rank, "free", now).planId).toBe("pro");
    const after = Date.parse("2027-01-02T00:00:00Z");
    expect(resolvePlan([stored({ status: "canceled" })], [], rank, "free", after).planId).toBe("free");
  });

  it("takes the highest of subscriptions and live grants", () => {
    const grants = [
      { userId: "u1", planId: "max", startsAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-31T00:00:00Z" },
      { userId: "u1", planId: "max", startsAt: "2027-01-01T00:00:00Z" },
    ];
    expect(resolvePlan([stored()], grants, rank, "free", now)).toMatchObject({ planId: "max", source: "grant" });
    const later = Date.parse("2026-12-31T12:00:00Z");
    expect(resolvePlan([stored()], grants, rank, "free", later)).toMatchObject({ planId: "pro", source: "subscription" });
  });

  it("ignores unknown plan ids", () => {
    expect(resolvePlan([stored({ planId: "legacy" })], [], rank, "free", now).planId).toBe("free");
  });
});

describe("provider routing", () => {
  it("sends INR to the Indian provider and the rest to the merchant of record", () => {
    const routing = routingFromEnv({ ATLAS_BILLING_INR_PROVIDER: "razorpay", ATLAS_BILLING_INTL_PROVIDER: "Paddle" });
    expect(providerForCurrency("INR", routing)).toBe("razorpay");
    expect(providerForCurrency("USD", routing)).toBe("paddle");
  });

  it("returns null when nothing is configured or the name is unknown", () => {
    const routing = routingFromEnv({ ATLAS_BILLING_INTL_PROVIDER: "stripe" });
    expect(providerForCurrency("USD", routing)).toBeNull();
    expect(providerForCurrency("INR", routing)).toBeNull();
  });

  it("compares signatures exactly", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("fake checkout", () => {
  it("returns a hosted URL carrying the plan", async () => {
    const s = await provider.createCheckout({
      userId: "u1",
      email: null,
      planId: "pro",
      interval: "year",
      currency: "USD",
      returnUrl: "http://localhost/account",
    });
    const url = new URL(s.url);
    expect(url.searchParams.get("plan")).toBe("pro");
    expect(url.searchParams.get("interval")).toBe("year");
    expect(s.providerRef).toMatch(/^fake_chk_/);
  });
});
