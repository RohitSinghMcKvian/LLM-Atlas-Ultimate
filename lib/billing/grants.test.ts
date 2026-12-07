import { describe, expect, it } from "vitest";
import { createMemoryGrantStore, grantActive, grantPlan, validateGrant, MAX_GRANT_DAYS } from "./grants";
import { resolvePlan } from "./subscriptions";
import { getPlan } from "./plans";

const NOW = Date.UTC(2026, 11, 7, 12);

describe("validateGrant", () => {
  it("accepts a paid plan with days and a reason", () => {
    expect(validateGrant({ planId: "pro", days: "30", reason: "  reviewer  " })).toEqual({
      ok: true,
      grant: { planId: "pro", days: 30, reason: "reviewer" },
    });
  });
  it("treats blank days as no expiry", () => {
    expect(validateGrant({ planId: "pro", days: "", reason: "x" })).toMatchObject({ ok: true, grant: { days: null } });
  });
  it("rejects unknown and free plans, bad days and a missing reason", () => {
    expect(validateGrant({ planId: "gold", days: "", reason: "x" }).ok).toBe(false);
    expect(validateGrant({ planId: "free", days: "", reason: "x" }).ok).toBe(false);
    expect(validateGrant({ planId: "pro", days: "0", reason: "x" }).ok).toBe(false);
    expect(validateGrant({ planId: "pro", days: "1.5", reason: "x" }).ok).toBe(false);
    expect(validateGrant({ planId: "pro", days: String(MAX_GRANT_DAYS + 1), reason: "x" }).ok).toBe(false);
    expect(validateGrant({ planId: "pro", days: "", reason: "   " }).ok).toBe(false);
  });
});

describe("grantPlan and endGrant", () => {
  const rank = (id: string) => getPlan(id)?.rank ?? -1;

  it("writes a grant that resolvePlan honours until it ends", async () => {
    const store = createMemoryGrantStore();
    const row = await grantPlan(store, "u1", { planId: "pro", days: 7, reason: "trial" }, "admin1", NOW);
    expect(row.expiresAt).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
    expect(grantActive(row, NOW + 1)).toBe(true);
    expect(resolvePlan([], store.rows, rank, "free", NOW + 1).planId).toBe("pro");

    await store.endGrant(row.id, new Date(NOW + 1000).toISOString());
    expect(store.rows).toHaveLength(1);
    expect(grantActive(store.rows[0], NOW + 2000)).toBe(false);
    expect(resolvePlan([], store.rows, rank, "free", NOW + 2000).planId).toBe("free");
  });

  it("withdraws a grant that has not started", async () => {
    const store = createMemoryGrantStore();
    const row = await grantPlan(store, "u1", { planId: "pro", days: null, reason: "x" }, "a", NOW + 10_000);
    await store.endGrant(row.id, new Date(NOW).toISOString());
    expect(store.rows).toHaveLength(0);
  });

  it("finds users by email case-insensitively", async () => {
    const store = createMemoryGrantStore([{ id: "u1", email: "Ada@Example.com" }]);
    expect((await store.findUserByEmail("  ada@example.com "))?.id).toBe("u1");
    expect(await store.findUserByEmail("nobody@example.com")).toBeNull();
  });
});
