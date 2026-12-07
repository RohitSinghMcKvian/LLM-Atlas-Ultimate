import { beforeEach, describe, expect, it } from "vitest";
import {
  allowanceFor,
  calendarMonth,
  checkAllowance,
  decideAllowance,
  nextPlan,
  planForUser,
  planLimitResponse,
  plansEnforced,
  type Allowance,
} from "./entitle";
import { newIdempotencyKey, recordUsage, resetUsageMemory } from "./ledger";
import { getPlan } from "./plans";
import { createMemoryStore } from "./subscriptions";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const spend = (userId: string, costMicroUsd: number, at: number, byok = false) =>
  recordUsage({
    userId,
    route: "router/chat",
    vertical: "develop",
    inputTokens: 10,
    outputTokens: 10,
    costMicroUsd,
    byok,
    idempotencyKey: newIdempotencyKey(),
    at,
  });

const allowance = (over: Partial<Allowance> = {}): Allowance => ({
  planId: "free",
  planName: "Free",
  periodSpent: 0,
  periodLimit: 1_000,
  periodResetsAt: NOW + 86_400_000,
  burstSpent: 0,
  burstLimit: 200,
  burstWindowHours: 5,
  ...over,
});

describe("plansEnforced", () => {
  it("is off unless switched on", () => {
    expect(plansEnforced(undefined)).toBe(false);
    expect(plansEnforced("")).toBe(false);
    expect(plansEnforced("0")).toBe(false);
    expect(plansEnforced("1")).toBe(true);
    expect(plansEnforced(" TRUE ")).toBe(true);
    expect(plansEnforced("on")).toBe(true);
  });
});

describe("calendarMonth", () => {
  it("spans the UTC month, including across a year end", () => {
    expect(calendarMonth(NOW)).toEqual({ start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
  });
});

describe("decideAllowance", () => {
  it("allows under both limits", () => {
    expect(decideAllowance(allowance({ periodSpent: 999, burstSpent: 199 }), NOW).ok).toBe(true);
  });
  it("blocks on the period limit first, resetting at period end", () => {
    const d = decideAllowance(allowance({ periodSpent: 1_000, burstSpent: 500 }), NOW);
    expect(d).toMatchObject({ ok: false, limit: "period", resetsAt: NOW + 86_400_000 });
  });
  it("blocks on the burst limit within the window", () => {
    const d = decideAllowance(allowance({ burstSpent: 200 }), NOW);
    expect(d).toMatchObject({ ok: false, limit: "burst", resetsAt: NOW + 5 * 3_600_000 });
  });
});

describe("nextPlan", () => {
  it("steps up by rank and stops at the top", () => {
    expect(nextPlan("free")?.id).toBe("starter");
    expect(nextPlan("pro")?.id).toBe("max");
    expect(nextPlan("max")).toBeNull();
    expect(nextPlan("nope")).toBeNull();
  });
});

describe("planForUser", () => {
  it("falls back to the default plan and calendar month with no store", async () => {
    const p = await planForUser("u1", NOW, null);
    expect(p.plan.id).toBe("free");
    expect(p.periodStart).toBe(Date.UTC(2026, 11, 1));
  });

  it("uses an active subscription's billing period", async () => {
    const store = createMemoryStore();
    const start = NOW - 3 * 86_400_000;
    const end = NOW + 27 * 86_400_000;
    await store.upsertSubscription({
      provider: "paddle",
      providerSubscriptionId: "sub_1",
      userId: "u1",
      planId: "pro",
      interval: "month",
      currency: "USD",
      status: "active",
      currentPeriodStart: iso(start),
      currentPeriodEnd: iso(end),
      cancelAtPeriodEnd: false,
      providerUpdatedAt: iso(start),
    });
    const p = await planForUser("u1", NOW, store);
    expect(p.plan.id).toBe("pro");
    expect(p.resolved.source).toBe("subscription");
    expect([p.periodStart, p.periodEnd]).toEqual([start, end]);
  });

  it("uses a manual grant with the calendar month", async () => {
    const store = createMemoryStore();
    store.addGrant({ userId: "u1", planId: "starter", startsAt: iso(NOW - 1000), expiresAt: null });
    const p = await planForUser("u1", NOW, store);
    expect(p.plan.id).toBe("starter");
    expect(p.resolved.source).toBe("grant");
    expect(p.periodEnd).toBe(Date.UTC(2027, 0, 1));
  });
});

describe("allowanceFor / checkAllowance (memory ledger)", () => {
  beforeEach(() => resetUsageMemory());
  const free = getPlan("free")!;

  it("counts this period's operator spend and ignores BYOK and other users", async () => {
    await spend("u1", 1_000, NOW - 60_000);
    await spend("u1", 5_000_000, NOW - 60_000, true);
    await spend("u2", 5_000_000, NOW - 60_000);
    await spend("u1", 7_000, Date.UTC(2026, 10, 20)); // last month
    const a = await allowanceFor("u1", NOW, null);
    expect(a.periodSpent).toBe(1_000);
    expect(a.burstSpent).toBe(1_000);
    expect(a.periodLimit).toBe(free.allowance.periodMicroUsd);
  });

  it("blocks once the burst allowance is spent inside the window", async () => {
    await spend("u1", free.allowance.burstMicroUsd, NOW - 60_000);
    const c = await checkAllowance("u1", NOW, null);
    expect(c).toMatchObject({ ok: false, limit: "burst" });
  });

  it("lets spend outside the burst window age out", async () => {
    await spend("u1", free.allowance.burstMicroUsd, NOW - (free.allowance.burstWindowHours + 1) * 3_600_000);
    expect((await checkAllowance("u1", NOW, null)).ok).toBe(true);
  });

  it("blocks once the period allowance is spent", async () => {
    await spend("u1", free.allowance.periodMicroUsd, Date.UTC(2026, 11, 2));
    expect(await checkAllowance("u1", NOW, null)).toMatchObject({ ok: false, limit: "period" });
  });
});

describe("planLimitResponse", () => {
  it("is a 402 with the upgrade target and Retry-After", async () => {
    const res = planLimitResponse({
      ok: false,
      allowance: allowance(),
      limit: "burst",
      resetsAt: Date.now() + 3_600_000,
    });
    expect(res.status).toBe(402);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(3_000);
    const body = await res.json();
    expect(body).toMatchObject({ code: "plan_limit", limit: "burst", plan: "free", upgradePlan: "starter", upgradeUrl: "/pricing" });
  });

  it("offers a key instead of an upgrade on the top plan", async () => {
    const res = planLimitResponse({
      ok: false,
      allowance: allowance({ planId: "max", planName: "Max" }),
      limit: "period",
      resetsAt: Date.now() + 1000,
    });
    const body = await res.json();
    expect(body.upgradePlan).toBeNull();
    expect(body.error).toMatch(/own API key/);
  });
});
