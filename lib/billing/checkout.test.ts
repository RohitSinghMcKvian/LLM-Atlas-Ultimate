import { describe, expect, it } from "vitest";
import { checkoutEnabled, startCheckout, type CheckoutDeps } from "./checkout";
import { createFakeProvider } from "./providers/fake";
import { createMemoryStore } from "./subscriptions";
import type { BillingProvider } from "./provider";

const fake = createFakeProvider({ secret: "s" });
const deps = (over: Partial<CheckoutDeps> = {}): CheckoutDeps => ({
  enabled: true,
  user: { id: "u1", email: "a@example.com" },
  store: createMemoryStore(),
  providerFor: async () => ({ id: "fake", provider: fake }),
  origin: "https://atlas.example",
  ...over,
});
const good = { planId: "pro", interval: "month", currency: "USD" };

describe("checkoutEnabled", () => {
  it("needs both the switch and confirmed prices", () => {
    expect(checkoutEnabled("1", false)).toBe(false);
    expect(checkoutEnabled(undefined, true)).toBe(false);
    expect(checkoutEnabled("on", true)).toBe(true);
  });
});

describe("startCheckout", () => {
  it("returns the hosted checkout URL with the return path and user", async () => {
    const r = await startCheckout(good, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const url = new URL(r.url);
    expect(url.searchParams.get("user")).toBe("u1");
    expect(url.searchParams.get("plan")).toBe("pro");
    expect(url.searchParams.get("return")).toBe("https://atlas.example/account?checkout=success");
  });

  it("is off when disabled, and needs a signed-in user", async () => {
    expect(await startCheckout(good, deps({ enabled: false }))).toMatchObject({ status: 404, code: "checkout_disabled" });
    expect(await startCheckout(good, deps({ user: null }))).toMatchObject({ status: 401, code: "auth_required" });
  });

  it("validates plan, interval and currency, and refuses the free plan", async () => {
    expect(await startCheckout({ ...good, planId: "gold" }, deps())).toMatchObject({ code: "unknown_plan" });
    expect(await startCheckout({ ...good, interval: "week" }, deps())).toMatchObject({ code: "bad_interval" });
    expect(await startCheckout({ ...good, currency: "EUR" }, deps())).toMatchObject({ code: "bad_currency" });
    expect(await startCheckout({ ...good, planId: "free" }, deps())).toMatchObject({ code: "free_plan" });
  });

  it("refuses a second subscription", async () => {
    const store = createMemoryStore();
    await store.upsertSubscription({
      provider: "fake",
      providerSubscriptionId: "s1",
      userId: "u1",
      planId: "starter",
      interval: "month",
      currency: "USD",
      status: "active",
      cancelAtPeriodEnd: false,
      providerUpdatedAt: new Date().toISOString(),
    });
    expect(await startCheckout(good, deps({ store }))).toMatchObject({ status: 409, code: "already_subscribed" });
  });

  it("allows a new checkout after a subscription has ended", async () => {
    const store = createMemoryStore();
    await store.upsertSubscription({
      provider: "fake",
      providerSubscriptionId: "s1",
      userId: "u1",
      planId: "starter",
      interval: "month",
      currency: "USD",
      status: "canceled",
      cancelAtPeriodEnd: false,
      providerUpdatedAt: new Date().toISOString(),
    });
    expect((await startCheckout(good, deps({ store }))).ok).toBe(true);
  });

  it("reports a missing provider or store as unconfigured", async () => {
    expect(await startCheckout(good, deps({ providerFor: async () => null }))).toMatchObject({ status: 503 });
    expect(await startCheckout(good, deps({ store: null }))).toMatchObject({ status: 503 });
  });

  it("hides provider error detail", async () => {
    const broken: BillingProvider = {
      ...fake,
      async createCheckout() {
        throw new Error("secret config detail req_123");
      },
    };
    const r = await startCheckout(good, deps({ providerFor: async () => ({ id: "fake", provider: broken }) }));
    expect(r).toMatchObject({ status: 502, code: "provider_error" });
    expect(JSON.stringify(r)).not.toMatch(/req_123/);
  });
});
