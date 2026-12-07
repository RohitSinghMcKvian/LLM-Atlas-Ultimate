import { beforeEach, describe, expect, it } from "vitest";
import { accountSummary, percentUsed } from "./account";
import { newIdempotencyKey, recordUsage, resetUsageMemory } from "./ledger";
import { createMemoryStore } from "./subscriptions";
import type { StoredSubscription } from "./subscriptions";

const NOW = Date.UTC(2026, 11, 7, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const sub = (over: Partial<StoredSubscription> = {}): StoredSubscription => ({
  provider: "paddle",
  providerSubscriptionId: "sub_1",
  providerCustomerId: "ctm_1",
  userId: "u1",
  planId: "pro",
  interval: "month",
  currency: "USD",
  status: "active",
  currentPeriodStart: iso(NOW - 86_400_000),
  currentPeriodEnd: iso(NOW + 29 * 86_400_000),
  cancelAtPeriodEnd: false,
  providerUpdatedAt: iso(NOW - 86_400_000),
  ...over,
});

describe("accountSummary", () => {
  beforeEach(() => resetUsageMemory());

  it("shows the free plan with no store", async () => {
    const s = await accountSummary("u1", NOW, null);
    expect(s.plan).toMatchObject({ id: "free", source: "default" });
    expect(s.subscription).toBeNull();
    expect(s.upgrade?.id).toBe("starter");
  });

  it("shows a live subscription, its spend and the next plan", async () => {
    const store = createMemoryStore();
    await store.upsertSubscription(sub());
    await recordUsage({
      userId: "u1",
      route: "router/chat",
      vertical: "develop",
      inputTokens: 1,
      outputTokens: 1,
      costMicroUsd: 1_234,
      byok: false,
      idempotencyKey: newIdempotencyKey(),
      at: NOW - 1000,
    });
    const s = await accountSummary("u1", NOW, store);
    expect(s.plan).toMatchObject({ id: "pro", source: "subscription" });
    expect(s.allowance.periodSpent).toBe(1_234);
    expect(s.subscription).toMatchObject({ provider: "paddle", status: "active", manageable: true });
    expect(s.upgrade?.id).toBe("max");
  });

  it("prefers the live subscription over a newer lapsed one", async () => {
    const store = createMemoryStore();
    await store.upsertSubscription(sub());
    await store.upsertSubscription(
      sub({ providerSubscriptionId: "sub_0", status: "canceled", planId: "starter", providerUpdatedAt: iso(NOW) }),
    );
    expect((await accountSummary("u1", NOW, store)).subscription?.status).toBe("active");
  });
});

describe("percentUsed", () => {
  it("clamps and rounds", () => {
    expect(percentUsed(0, 100)).toBe(0);
    expect(percentUsed(333, 1000)).toBe(33);
    expect(percentUsed(5000, 1000)).toBe(100);
    expect(percentUsed(1, 0)).toBe(100);
  });
});
